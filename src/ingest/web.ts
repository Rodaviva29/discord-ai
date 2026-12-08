import * as cheerio from "cheerio";
import type { WebSource } from "../config.ts";
import type { Db } from "../db/client.ts";
import { logger } from "../logger.ts";
import type { Embedder } from "./embed.ts";
import { extractPage } from "./extract.ts";
import { countDocuments, pruneUnseen, type SourceDocument, upsertDocuments } from "./store.ts";

const USER_AGENT = "discord-ai-knowledge-bot/1.0";
const DELAY_MS = 300;
/** Page limit per crawl, as a safety net. */
const MAX_PAGES = 2000;
const SKIP_EXTENSIONS =
  /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|json|xml|pdf|zip|mp4|webm|woff2?|ttf|txt)$/i;

async function fetchText(
  url: string,
): Promise<{ status: number; type: string; body: string; finalUrl: string }> {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/html,application/xml;q=0.9,*/*;q=0.5" },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  return {
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    body: await response.text(),
    finalUrl: response.url,
  };
}

/** The robots.txt Disallow rules for "User-agent: *", and the declared sitemaps. */
async function readRobots(origin: string): Promise<{ disallow: string[]; sitemaps: string[] }> {
  const disallow: string[] = [];
  const sitemaps: string[] = [];
  try {
    const { status, body } = await fetchText(`${origin}/robots.txt`);
    if (status !== 200) return { disallow, sitemaps };
    let applies = false;
    for (const raw of body.split("\n")) {
      const line = raw.replace(/#.*/, "").trim();
      const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
      if (!match?.[1] || match[2] === undefined) continue;
      const key = match[1].toLowerCase();
      const value = match[2].trim();
      if (key === "user-agent") applies = value === "*";
      else if (key === "disallow" && applies && value) disallow.push(value);
      else if (key === "sitemap" && value) sitemaps.push(value);
    }
  } catch (err) {
    logger.warn({ err, origin }, "Could not read robots.txt");
  }
  return { disallow, sitemaps };
}

async function readSitemap(url: string, depth = 0): Promise<string[]> {
  if (depth > 2) return [];
  try {
    const { status, type, body } = await fetchText(url);
    if (status !== 200 || !/xml/.test(type)) return [];
    const $ = cheerio.load(body, { xml: true });
    const nested = $("sitemap > loc")
      .map((_, el) => $(el).text().trim())
      .get();
    const pages = $("url > loc")
      .map((_, el) => $(el).text().trim())
      .get();
    for (const child of nested) pages.push(...(await readSitemap(child, depth + 1)));
    return pages;
  } catch {
    return [];
  }
}

function normalize(raw: string): string | null {
  try {
    const url = new URL(raw);
    url.hash = "";
    url.search = "";
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString();
  } catch {
    return null;
  }
}

export type CrawlStats = {
  site: string;
  pages: number;
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  failed: number;
};

/** Crawls a site (sitemap and internal links) and indexes each page. */
export async function ingestWebSource(
  db: Db,
  embedder: Embedder,
  embeddingModel: string,
  source: WebSource,
  excludePaths: string[] = [],
): Promise<CrawlStats> {
  const startedAt = new Date();
  const origin = new URL(source.url).origin;
  const stats: CrawlStats = {
    site: origin,
    pages: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    failed: 0,
  };

  const robots = await readRobots(origin);
  const allowed = (url: string) => {
    const parsed = new URL(url);
    return (
      parsed.origin === origin &&
      !SKIP_EXTENSIONS.test(parsed.pathname) &&
      !excludePaths.some((prefix) => parsed.pathname.startsWith(prefix)) &&
      !robots.disallow.some((rule) => parsed.pathname.startsWith(rule))
    );
  };

  const queue: string[] = [];
  const seen = new Set<string>();
  const enqueue = (raw: string) => {
    const url = normalize(raw);
    if (!url || seen.has(url) || !allowed(url)) return;
    seen.add(url);
    queue.push(url);
  };

  enqueue(source.url);
  const sitemapUrls = robots.sitemaps.length ? robots.sitemaps : [`${origin}/sitemap.xml`];
  for (const sitemap of sitemapUrls) {
    for (const page of await readSitemap(sitemap)) enqueue(page);
  }

  const docs: SourceDocument[] = [];
  while (queue.length && stats.pages < MAX_PAGES) {
    let url = queue.shift() as string;
    try {
      const { status, type, body, finalUrl } = await fetchText(url);
      // A page that redirects is indexed only under its final address.
      const landed = normalize(finalUrl);
      if (landed && landed !== url) {
        if (seen.has(landed) || !allowed(landed)) continue;
        seen.add(landed);
        url = landed;
      }
      if (status !== 200 || !type.includes("text/html")) {
        if (status >= 500 || status === 429 || status === 403) stats.failed++;
        continue;
      }
      const page = extractPage(body, url);
      for (const link of page.links) enqueue(link);
      if (page.noindex || page.markdown.length < 50) continue;

      stats.pages++;
      docs.push({
        sourceType: source.type,
        externalId: url,
        url,
        title: page.title,
        content: page.markdown,
        metadata: { lang: page.lang },
      });
    } catch (err) {
      stats.failed++;
      logger.warn({ err, url }, "Failed to read page");
    }
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
  }

  const upserted = await upsertDocuments(db, embedder, embeddingModel, docs, (seconds) =>
    logger.info({ site: origin, seconds }, "Voyage rate limit reached; waiting"),
  );
  Object.assign(stats, upserted);

  // Only remove vanished pages if the crawl went well; a site that is down or a block
  // must not empty the index.
  const before = await countDocuments(db, source.type, origin);
  const healthy = stats.failed === 0 && stats.pages >= before * 0.5;
  if (healthy) stats.removed = await pruneUnseen(db, source.type, origin, startedAt);
  else if (before > 0) logger.warn(stats, "Crawl incomplete; nothing removed");

  return stats;
}
