import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { hybridSearch } from "../search/hybrid.ts";

const query = process.argv.slice(2).join(" ").trim();
if (!query) {
  console.error('Usage: pnpm search "your question"');
  process.exit(1);
}

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const embedder = createEmbedder(
  config.VOYAGE_API_KEY,
  config.EMBEDDING_MODEL,
  config.RERANK_MODEL || undefined,
);

try {
  const results = await hybridSearch(db, embedder, query);
  if (!results.length) console.log("No results.");
  for (const [i, r] of results.entries()) {
    const preview = r.content.replace(/\s+/g, " ").slice(0, 220);
    console.log(
      `\n${i + 1}. [${r.sourceType}] ${r.title ?? "(untitled)"}  (${r.score.toFixed(4)})`,
    );
    console.log(`   ${r.url ?? ""}`);
    console.log(`   ${preview}`);
  }
} finally {
  await pool.end();
}
