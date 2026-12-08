import * as cheerio from "cheerio";
import TurndownService from "turndown";

const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
turndown.remove(["script", "style", "noscript", "iframe", "svg", "button", "form"]);

export type ExtractedPage = {
  title: string | null;
  lang: string | null;
  markdown: string;
  /** Absolute links found on the page, without the fragment. */
  links: string[];
  noindex: boolean;
};

export function extractPage(html: string, pageUrl: string): ExtractedPage {
  const $ = cheerio.load(html);

  const links = new Set<string>();
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    try {
      const url = new URL(href, pageUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
      url.hash = "";
      links.add(url.toString());
    } catch {
      // invalid href: skip it
    }
  });

  const title =
    $('meta[property="og:title"]').attr("content")?.trim() ||
    $("title").first().text().trim() ||
    $("h1").first().text().trim() ||
    null;
  const lang = $("html").attr("lang")?.trim() || null;
  const noindex = /noindex/i.test($('meta[name="robots"]').attr("content") ?? "");

  const root = $("main").first().length
    ? $("main").first()
    : $("article").first().length
      ? $("article").first()
      : $("body");
  root.find("nav, header, footer, aside, [aria-hidden=true], [role=navigation]").remove();

  const markdown = turndown
    .turndown(root.html() ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, lang, markdown, links: [...links], noindex };
}
