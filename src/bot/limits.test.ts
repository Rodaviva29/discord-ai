import { expect, test } from "vitest";
import { SlidingWindow } from "./limits.ts";

test("the limit counts per key and frees up over time", () => {
  const limit = new SlidingWindow(2, 1000);
  expect(limit.allow("a", 0)).toBe(true);
  expect(limit.allow("a", 100)).toBe(true);
  expect(limit.allow("a", 200)).toBe(false);
  expect(limit.allow("b", 200)).toBe(true);
  // A refused request does not count towards the window.
  expect(limit.allow("a", 1050)).toBe(true);
  expect(limit.allow("a", 1060)).toBe(false);
});
