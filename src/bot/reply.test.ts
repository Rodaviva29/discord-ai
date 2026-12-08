import { expect, test } from "vitest";
import { estimateCostUsd } from "../agent/usage.ts";
import { splitForDiscord } from "./reply.ts";

test("short messages stay whole", () => {
  expect(splitForDiscord("  hello  ")).toEqual(["hello"]);
  expect(splitForDiscord("")).toEqual([]);
});

test("long messages are cut at line breaks, without losing text", () => {
  const lines = Array.from({ length: 120 }, (_, i) => `linha ${i} ${"x".repeat(40)}`);
  const parts = splitForDiscord(lines.join("\n"));
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(2000);
  expect(parts.join("\n")).toBe(lines.join("\n"));
});

test("text without line breaks is cut at the limit", () => {
  const parts = splitForDiscord("x".repeat(4500));
  expect(parts.map((p) => p.length)).toEqual([2000, 2000, 500]);
});

test("estimated cost per model", () => {
  const usage = {
    inputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 0,
  };
  expect(estimateCostUsd({ ...usage, model: "claude-sonnet-5-5" })).toBeCloseTo(2 + 1 + 0.1);
  expect(estimateCostUsd({ ...usage, model: "some-other-model" })).toBeNull();
});
