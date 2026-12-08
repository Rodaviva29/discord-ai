import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { actionLog, usageLog } from "../db/schema.ts";

/** In-memory limit of events per key within a time window. */
export class SlidingWindow {
  private readonly hits = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** Records an event and returns true if it still fits within the limit. */
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

/** How many times a user triggered an action in the last 24 hours. */
export async function actionsToday(db: Db, userId: string, action: string): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(actionLog)
    .where(
      and(
        eq(actionLog.requestedBy, userId),
        eq(actionLog.action, action),
        gte(actionLog.createdAt, since),
      ),
    );
  return row?.n ?? 0;
}

/** Daily budget: once spent, the bot stops replying on its own initiative. */
export class DailyBudget {
  private cached: { at: number; spent: number } | null = null;
  private readonly db: Db;
  private readonly limitUsd: number | undefined;

  constructor(db: Db, limitUsd: number | undefined) {
    this.db = db;
    this.limitUsd = limitUsd;
  }

  async exhausted(): Promise<boolean> {
    if (this.limitUsd === undefined) return false;
    if (!this.cached || Date.now() - this.cached.at > 60_000) {
      const [row] = await this.db
        .select({ spent: sql<number>`coalesce(sum(${usageLog.costUsd}), 0)::float8` })
        .from(usageLog)
        .where(gte(usageLog.createdAt, sql`date_trunc('day', now())`));
      this.cached = { at: Date.now(), spent: row?.spent ?? 0 };
    }
    return this.cached.spent >= this.limitUsd;
  }
}
