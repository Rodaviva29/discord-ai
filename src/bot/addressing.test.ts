import { expect, test } from "vitest";
import { callsByName, isReactionCommentary, replyText } from "./addressing.ts";

const names = ["Café Bot", "Helper Bot"];

test("recognizes the name with or without accents, capitals and punctuation", () => {
  for (const text of ["hi café bot", "Hi CAFE BOT!", "cafe-bot, help me here", "hey Helper Bots"]) {
    expect(callsByName(text, names)).toBe(true);
  }
});

test("does not mistake other words for the name", () => {
  for (const text of ["I had a café", "the bot in the park", "supercafe bot", ""]) {
    expect(callsByName(text, names)).toBe(false);
  }
  expect(callsByName("hello bot", ["Bot"])).toBe(false);
});

test("detects commentary on its own reaction", () => {
  expect(isReactionCommentary("I reacted with 👍 to the message.")).toBe(true);
  expect(isReactionCommentary("Já reagi com 👍 à mensagem.")).toBe(true);
  expect(isReactionCommentary("Reaction added!")).toBe(true);
  expect(isReactionCommentary("You're welcome! Run `!list` to see what you follow.")).toBe(false);
});

test("leftovers with no words are never sent", () => {
  for (const noise of ["î", "…", " . ", "👋", ""]) {
    expect(replyText(noise, false)).toBe("");
    expect(replyText(noise, true)).toBe("");
  }
});

test("after a reaction, only text with content goes out", () => {
  expect(replyText("No problem!", true)).toBe("");
  expect(replyText("I reacted with 👍 to the message.", true)).toBe("");
  expect(replyText("No problem!", false)).toBe("No problem!");
  const useful = "No problem! If it fails again, run `!list` and tell me what shows up.";
  expect(replyText(useful, true)).toBe(useful);
});
