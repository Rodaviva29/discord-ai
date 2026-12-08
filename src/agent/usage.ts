import type { Db } from "../db/client.ts";
import { usageLog } from "../db/schema.ts";
import type { LlmUsage } from "../llm/types.ts";

/**
 * Prices in USD per million tokens. Models missing from the table get no cost estimate:
 * their tokens are still recorded, and they do not count towards the daily budget.
 */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
/** Cache writes cost about 1.25 times the normal input price. */
const CACHE_WRITE_MULTIPLIER = 1.25;

export function estimateCostUsd(usage: LlmUsage): number | null {
  const price = PRICES[usage.model];
  if (!price) return null;
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.input * CACHE_WRITE_MULTIPLIER) /
    1_000_000
  );
}

export async function recordUsage(db: Db, purpose: string, usage: LlmUsage | null) {
  if (!usage) return;
  const cost = estimateCostUsd(usage);
  await db.insert(usageLog).values({
    purpose,
    model: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    costUsd: cost === null ? null : cost.toFixed(6),
  });
}
