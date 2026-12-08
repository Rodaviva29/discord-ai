import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { loadConfig, webSources } from "../config.ts";
import { createDb } from "../db/client.ts";
import { documents } from "../db/schema.ts";
import { syncDiscordHistory } from "../discord/backfill.ts";
import { indexDirtyDays } from "../discord/store.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { ingestGithubSource } from "../ingest/github.ts";
import { ingestWebSource } from "../ingest/web.ts";
import { JOBS } from "../jobs.ts";
import { logger } from "../logger.ts";

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const embedder = createEmbedder(
  config.VOYAGE_API_KEY,
  config.EMBEDDING_MODEL,
  config.RERANK_MODEL || undefined,
);

const boss = new PgBoss(config.DATABASE_URL);
boss.on("error", (err) => logger.error({ err }, "Job queue error"));
await boss.start();

/** Registers a scheduled job (cron, in UTC) that never runs in parallel with itself. */
async function job(name: string, cron: string, handler: () => Promise<void>) {
  await boss.createQueue(name, { policy: "singleton" });
  await boss.schedule(name, cron);
  await boss.work(name, async () => {
    try {
      await handler();
    } catch (err) {
      logger.error({ err, job: name }, "Job failed");
      throw err;
    }
  });
}

await job(JOBS.web, "0 4 * * *", async () => {
  for (const source of webSources(config)) {
    logger.info(
      await ingestWebSource(db, embedder, config.EMBEDDING_MODEL, source, config.WEB_EXCLUDE_PATHS),
      "Crawl finished",
    );
  }
});

await job(JOBS.github, "30 4 * * *", async () => {
  for (const source of config.GITHUB_REPOS) {
    logger.info(
      await ingestGithubSource(db, embedder, config.EMBEDDING_MODEL, source, config.GITHUB_TOKEN),
      "GitHub indexed",
    );
  }
});

// Imports missing history and new threads; real time is handled by the bot.
await job(JOBS.discordSync, "0 * * * *", async () => {
  if (!config.DISCORD_INDEX_CHANNELS.length) return;
  const stats = await syncDiscordHistory(
    db,
    config.DISCORD_TOKEN,
    config.DISCORD_GUILD_ID,
    config.DISCORD_INDEX_CHANNELS,
  );
  logger.info(stats, "Discord history synced");
});

// Reindexes the conversations of days with new, edited or deleted messages.
await job(JOBS.discordIndex, "*/2 * * * *", async () => {
  let total = 0;
  for (;;) {
    const done = await indexDirtyDays(
      db,
      embedder,
      config.EMBEDDING_MODEL,
      config.DISCORD_GUILD_ID,
    );
    total += done;
    if (!done) break;
  }
  if (total) logger.info({ days: total }, "Discord conversations reindexed");
});

// On startup, sync the history right away instead of waiting for the top of the hour.
if (config.DISCORD_INDEX_CHANNELS.length) await boss.send(JOBS.discordSync, {});

// On a fresh install the knowledge base is empty: build it now, without waiting for the
// daily schedules.
const indexed = await db
  .select({ sourceType: documents.sourceType, n: sql<number>`count(*)::int` })
  .from(documents)
  .groupBy(documents.sourceType);
const has = (...types: string[]) => indexed.some((row) => types.includes(row.sourceType));
if (webSources(config).length && !has("docs", "website")) await boss.send(JOBS.web, {});
if (config.GITHUB_REPOS.length && !has("github")) await boss.send(JOBS.github, {});

logger.info("Worker started");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    logger.info({ signal }, "Shutting down");
    await boss.stop();
    await pool.end();
    process.exit(0);
  });
}
