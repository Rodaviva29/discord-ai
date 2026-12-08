import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { hybridSearch } from "../search/hybrid.ts";

/**
 * Evaluates search: for each question in evals/retrieval.json, checks at which position
 * an expected page shows up, with and without reranking.
 */
const FILE = "evals/retrieval.json";
if (!existsSync(FILE)) {
  console.error(
    `${FILE} not found. Copy evals/retrieval.example.json and write your own questions.`,
  );
  process.exit(1);
}

const cases = z
  .array(z.object({ q: z.string(), expect: z.array(z.string()).min(1) }))
  .parse(JSON.parse(readFileSync(FILE, "utf8")));

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const embedder = createEmbedder(
  config.VOYAGE_API_KEY,
  config.EMBEDDING_MODEL,
  config.RERANK_MODEL || undefined,
);

async function run(rerank: boolean) {
  let hit1 = 0;
  let hit3 = 0;
  let reciprocal = 0;
  const misses: string[] = [];
  for (const { q, expect } of cases) {
    const results = await hybridSearch(db, embedder, q, { limit: 8, rerank });
    const rank = results.findIndex((r) => expect.some((path) => r.url?.includes(path))) + 1;
    if (rank === 1) hit1++;
    if (rank >= 1 && rank <= 3) hit3++;
    if (rank) reciprocal += 1 / rank;
    if (rank !== 1) misses.push(`  position ${rank || "-"}: ${q}`);
  }
  const pct = (n: number) => `${Math.round((n / cases.length) * 100)}%`;
  console.log(`\n${rerank ? "With reranking" : "Without reranking"} (${cases.length} questions)`);
  console.log(
    `  1st place: ${pct(hit1)}   top 3: ${pct(hit3)}   MRR: ${(reciprocal / cases.length).toFixed(3)}`,
  );
  if (misses.length) console.log(misses.join("\n"));
}

try {
  await run(false);
  if (embedder.rerank) await run(true);
} finally {
  await pool.end();
}
