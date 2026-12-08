import type { Message } from "discord.js";

const DISCORD_LIMIT = 2000;

/** Splits text into messages that fit Discord's limit, cutting at line breaks. */
export function splitForDiscord(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > DISCORD_LIMIT) {
    const window = rest.slice(0, DISCORD_LIMIT);
    const breakAt = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"));
    const cut = breakAt > DISCORD_LIMIT / 2 ? breakAt : DISCORD_LIMIT;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Keeps the "is typing…" indicator on until the returned function is called. */
export function keepTyping(message: Message): () => void {
  const channel = message.channel;
  if (!("sendTyping" in channel)) return () => {};
  const send = () => channel.sendTyping().catch(() => {});
  send();
  // Discord's indicator lasts about 10 seconds.
  const timer = setInterval(send, 8000);
  return () => clearInterval(timer);
}
