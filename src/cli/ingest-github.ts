import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { ingestGithubSource } from "../ingest/github.ts";
import { logger } from "../logger.ts";

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const embedder = createEmbedder(
  config.VOYAGE_API_KEY,
  config.EMBEDDING_MODEL,
  config.RERANK_MODEL || undefined,
);

// A repository passed on the command line replaces the configured list.
const repo = process.argv[2];
const repos = repo ? [repo] : config.GITHUB_REPOS;
if (!repos.length) logger.warn("GITHUB_REPOS is empty; nothing to index");

try {
  for (const source of repos) {
    const stats = await ingestGithubSource(
      db,
      embedder,
      config.EMBEDDING_MODEL,
      source,
      config.GITHUB_TOKEN,
    );
    logger.info(stats, "GitHub indexed");
  }
} finally {
  await pool.end();
}
