import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadDatabaseUrl } from "../config.ts";
import { logger } from "../logger.ts";
import { createDb } from "./client.ts";

/** Arbitrary key of the lock that keeps two migrations from running at once. */
const LOCK_KEY = 728_415_903;

const { db, pool } = createDb(loadDatabaseUrl());
// The bot and the worker both run this on startup; the lock makes the second wait for the first.
const lock = await pool.connect();
try {
  await lock.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
  await migrate(db, { migrationsFolder: "./drizzle" });
  logger.info("Migrations applied");
} finally {
  await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
  lock.release();
  await pool.end();
}
