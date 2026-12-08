import { expect, test } from "vitest";
import { buildSystem, isStyle, type Profile } from "./prompt.ts";
import { isSingleEmoji, toolsFor } from "./tools.ts";

const profile: Profile = {
  name: "Acme",
  description: "Acme is a note-taking app.",
  extraTopics: "productivity methods",
  language: "English",
};

test("accepts only a single Unicode emoji", () => {
  for (const ok of ["🎉", "👍", "❤️", "👍🏽", "👨‍👩‍👧", " 😂 "])
    expect(isSingleEmoji(ok)).toBe(true);
  for (const bad of ["", "ok", "🎉🎉", "<:custom:123>", "a🎉", ":tada:"]) {
    expect(isSingleEmoji(bad)).toBe(false);
  }
});

test("without actions the agent only has the search tools", () => {
  expect(toolsFor(undefined).map((t) => t.name)).toEqual(["search", "open_document"]);
});

test("profile, style and notes go into the prompt, with the cache breakpoint last", () => {
  const system = buildSystem(profile, ["note A"], "serious");
  expect(system).toHaveLength(3);
  expect(system[0]?.text).toContain("the Acme community");
  expect(system[0]?.text).toContain("Acme is a note-taking app.");
  expect(system[0]?.text).toContain("and productivity methods");
  expect(system[0]?.text).toContain("English by default");
  expect(system[1]?.text).toContain("Serious mode");
  expect(system[2]?.text).toContain("note A");
  expect(system.map((block) => Boolean(block.cache_control))).toEqual([false, false, true]);
});

test("the prompt reads naturally when the optional profile fields are empty", () => {
  const [base] = buildSystem({ ...profile, description: "", extraTopics: "" }, []);
  expect(base?.text).toContain("on Discord. You help members");
  expect(base?.text).toContain("this Discord community. Greetings");
});

test("style keys", () => {
  expect(isStyle("silly")).toBe(true);
  expect(isStyle("other")).toBe(false);
});
