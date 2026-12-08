import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadDatabaseUrl, loadEmbeddingSpec } from "../config.ts";
import { logger } from "../logger.ts";
import { createDb, type Db } from "./client.ts";

/** Arbitrary key of the lock that keeps two migrations from running at once. */
const LOCK_KEY = 728_415_903;
const SIGNATURE_KEY = "embedding_signature";

/**
 * Vectors from different models, or of different sizes, cannot be compared. When the
 * embedding configuration changes, this empties the search index, resizes the vector
 * column if needed and queues the stored Discord history for reindexing. The worker then
 * rebuilds everything from the sources.
 */
async function alignEmbeddings(db: Db): Promise<void> {
  const spec = loadEmbeddingSpec();
  const signature = `${spec.provider}:${spec.model}:${spec.dimensions}`;

  const column = await db.execute<{ dimensions: number }>(sql`
    SELECT atttypmod AS dimensions FROM pg_attribute
    WHERE attrelid = 'chunks'::regclass AND attname = 'embedding'
  `);
  const currentDimensions = column.rows[0]?.dimensions ?? spec.dimensions;
  const stored = await db.execute<{ value: unknown }>(
    sql`SELECT value FROM settings WHERE key = ${SIGNATURE_KEY}`,
  );
  const previous = stored.rows[0]?.value;
  const remember = () =>
    db.execute(sql`
      INSERT INTO settings (key, value) VALUES (${SIGNATURE_KEY}, ${JSON.stringify(signature)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
    `);

  // First run on this database: whatever is indexed was made with the current settings.
  if (previous === undefined && currentDimensions === spec.dimensions) {
    await remember();
    return;
  }
  if (previous === signature && currentDimensions === spec.dimensions) return;

  logger.warn(
    { from: previous ?? null, to: signature },
    "Embedding configuration changed; the knowledge base will be rebuilt",
  );
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM documents`);
    if (currentDimensions !== spec.dimensions) {
      await tx.execute(sql`DROP INDEX IF EXISTS chunks_embedding_idx`);
      await tx.execute(
        sql.raw(`ALTER TABLE chunks ALTER COLUMN embedding TYPE vector(${spec.dimensions})`),
      );
      await tx.execute(
        sql`CREATE INDEX chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops)`,
      );
    }
    await tx.execute(sql`
      INSERT INTO discord_dirty (channel_id, day)
      SELECT DISTINCT channel_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
      FROM discord_messages
      ON CONFLICT DO NOTHING
    `);
  });
  await remember();
}

const { db, pool } = createDb(loadDatabaseUrl());
// The bot and the worker both run this on startup; the lock makes the second wait for the first.
const lock = await pool.connect();
try {
  await lock.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
  await migrate(db, { migrationsFolder: "./drizzle" });
  await alignEmbeddings(db);
  logger.info("Migrations applied");
} finally {
  await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
  lock.release();
  await pool.end();
}
