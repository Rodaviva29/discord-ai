import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { syncDiscordHistory } from "../discord/backfill.ts";
import { indexDirtyDays } from "../discord/store.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { logger } from "../logger.ts";

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const embedder = createEmbedder(config.VOYAGE_API_KEY, config.EMBEDDING_MODEL);

try {
  if (!config.DISCORD_INDEX_CHANNELS.length) {
    logger.warn("DISCORD_INDEX_CHANNELS is empty; nothing to import");
  } else {
    const stats = await syncDiscordHistory(
      db,
      config.DISCORD_TOKEN,
      config.DISCORD_GUILD_ID,
      config.DISCORD_INDEX_CHANNELS,
    );
    logger.info(stats, "History imported");
    let days = 0;
    for (;;) {
      const done = await indexDirtyDays(
        db,
        embedder,
        config.EMBEDDING_MODEL,
        config.DISCORD_GUILD_ID,
      );
      days += done;
      if (!done) break;
      logger.info({ days }, "Days indexed");
    }
  }
} finally {
  await pool.end();
}
