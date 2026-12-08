import { expect, test } from "vitest";
import { removedNotes } from "./notes.ts";

test("a note that disappears between reloads counts as withdrawn", () => {
  expect(removedNotes(["a", "b", "c"], ["a", "c"])).toEqual(["b"]);
  expect(removedNotes(["a"], ["a", "b"])).toEqual([]);
  expect(removedNotes([], [])).toEqual([]);
});
