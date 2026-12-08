import { loadConfig, webSources } from "../config.ts";
import { createDb } from "../db/client.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { ingestWebSource } from "../ingest/web.ts";
import { logger } from "../logger.ts";

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const embedder = createEmbedder(
  config.VOYAGE_API_KEY,
  config.EMBEDDING_MODEL,
  config.RERANK_MODEL || undefined,
);

try {
  const sources = webSources(config);
  if (!sources.length) logger.warn("DOCS_URLS and WEBSITE_URLS are empty; nothing to crawl");
  for (const source of sources) {
    logger.info({ site: source.url }, "Crawling");
    const stats = await ingestWebSource(
      db,
      embedder,
      config.EMBEDDING_MODEL,
      source,
      config.WEB_EXCLUDE_PATHS,
    );
    logger.info(stats, "Crawl finished");
  }
} finally {
  await pool.end();
}
