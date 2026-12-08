import { expect, test } from "vitest";
import { dayOf, splitConversations } from "./conversations.ts";

const at = (minutes: number) => new Date(Date.UTC(2026, 0, 5, 10, 0) + minutes * 60_000);
const msg = (id: string, minutes: number, content: string) => ({
  id,
  authorName: "ana",
  content,
  createdAt: at(minutes),
});
const long = "x".repeat(80);

test("a long pause separates conversations", () => {
  const conversations = splitConversations([
    msg("1", 0, long),
    msg("2", 5, "second"),
    msg("3", 50, long),
  ]);
  expect(conversations.map((c) => c.firstMessageId)).toEqual(["1", "3"]);
  expect(conversations[0]?.text).toBe(`[ana]: ${long}\n\n[ana]: second`);
});

test("very long conversations are split", () => {
  const messages = Array.from({ length: 65 }, (_, i) => msg(String(i), i / 10, long));
  expect(splitConversations(messages).map((c) => c.firstMessageId)).toEqual(["0", "30", "60"]);
});

test("conversations with almost no text are not indexed", () => {
  expect(splitConversations([msg("1", 0, "ok"), msg("2", 1, "thanks")])).toEqual([]);
});

test("the day is computed in UTC", () => {
  expect(dayOf(new Date("2026-03-01T23:59:59Z"))).toBe("2026-03-01");
});
