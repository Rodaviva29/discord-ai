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

test("the note-saving tool is offered only when the action exists", () => {
  const actions = {
    sendOwnerNote: async () => "",
    sendSelfDm: async () => "",
    editOwnMessage: async () => "",
    react: async () => "",
  };
  const names = (extra: object) => toolsFor({ ...actions, ...extra }).map((t) => t.name);
  expect(names({})).not.toContain("save_note");
  expect(names({ saveNote: async () => "" })).toContain("save_note");
  expect(names({})).not.toContain("pin_message");
  expect(names({ pinMessage: async () => "" })).toContain("pin_message");
  expect(names({})).not.toContain("create_poll");
  expect(names({ createPoll: async () => "" })).toContain("create_poll");
  expect(names({})).toContain("send_self_dm");
  expect(names({ sendSelfDm: undefined })).not.toContain("send_self_dm");
});

test("profile, style and notes go into the prompt, most stable block first", () => {
  const system = buildSystem(profile, ["note A"], "serious");
  expect(system).toHaveLength(3);
  expect(system[0]).toContain("the Acme community");
  expect(system[0]).toContain("Acme is a note-taking app.");
  expect(system[0]).toContain("and productivity methods");
  expect(system[0]).toContain("English by default");
  expect(system[1]).toContain("Serious mode");
  expect(system[2]).toContain("note A");
});

test("the prompt reads naturally when the optional profile fields are empty", () => {
  const [base] = buildSystem({ ...profile, description: "", extraTopics: "" }, []);
  expect(base).toContain("on Discord. You help members");
  expect(base).toContain("this Discord community. Greetings");
});

test("withdrawn notes get their own block, after the notes", () => {
  const system = buildSystem(profile, ["note A"], "funny", ["old note"]);
  expect(system).toHaveLength(4);
  expect(system[3]).toContain("Withdrawn notes");
  expect(system[3]).toContain("- old note");
  expect(buildSystem(profile, ["note A"], "funny", [])).toHaveLength(3);
});

test("style keys", () => {
  expect(isStyle("silly")).toBe(true);
  expect(isStyle("other")).toBe(false);
});
