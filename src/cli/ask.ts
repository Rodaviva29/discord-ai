import Anthropic from "@anthropic-ai/sdk";
import { runAgent } from "../agent/run.ts";
import { communityProfile, loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { createEmbedder } from "../ingest/embed.ts";

const message = process.argv.slice(2).join(" ").trim();
if (!message) {
  console.error('Usage: pnpm ask "your question"');
  process.exit(1);
}

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);

try {
  const started = Date.now();
  const result = await runAgent(
    {
      db,
      embedder: createEmbedder(
        config.VOYAGE_API_KEY,
        config.EMBEDDING_MODEL,
        config.RERANK_MODEL || undefined,
      ),
      anthropic: new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }),
      model: config.AGENT_MODEL,
      profile: communityProfile(config),
    },
    { channelContext: [], authorName: "test", message, ownerNotes: [] },
  );
  console.log(result.refused ? "(the model declined to answer)" : result.text);
  console.log(`\n[${result.toolCalls} tool calls, ${((Date.now() - started) / 1000).toFixed(1)}s]`);
} finally {
  await pool.end();
}
