import type { Db } from "../db/client.ts";
import { usageLog } from "../db/schema.ts";

/** Prices in USD per million tokens. Models missing from the table get no cost estimate. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
/** Cache writes cost about 1.25 times the normal input price. */
const CACHE_WRITE_MULTIPLIER = 1.25;

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

export function estimateCostUsd(model: string, usage: Usage): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return (
    (usage.input_tokens * price.input +
      usage.output_tokens * price.output +
      cacheRead * price.cacheRead +
      cacheWrite * price.input * CACHE_WRITE_MULTIPLIER) /
    1_000_000
  );
}

export async function recordUsage(db: Db, purpose: string, model: string, usage: Usage) {
  const cost = estimateCostUsd(model, usage);
  await db.insert(usageLog).values({
    purpose,
    model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    costUsd: cost === null ? null : cost.toFixed(6),
  });
}
