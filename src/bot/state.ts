import { eq, lt } from "drizzle-orm";
import { DEFAULT_STYLE, isStyle } from "../agent/prompt.ts";
import type { Db } from "../db/client.ts";
import { botReplies, settings } from "../db/schema.ts";
import type { StyleKey } from "../i18n.ts";

const STYLE_KEY = "style";
const REPLY_RETENTION_DAYS = 30;

export async function loadStyle(db: Db): Promise<StyleKey> {
  const [row] = await db.select().from(settings).where(eq(settings.key, STYLE_KEY));
  return isStyle(row?.value) ? row.value : DEFAULT_STYLE;
}

export async function saveStyle(db: Db, style: StyleKey): Promise<void> {
  await db
    .insert(settings)
    .values({ key: STYLE_KEY, value: style })
    .onConflictDoUpdate({ target: settings.key, set: { value: style, updatedAt: new Date() } });
}

/** Reads a boolean setting; returns the fallback if it was never stored. */
export async function loadFlag(db: Db, key: string, fallback: boolean): Promise<boolean> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  return typeof row?.value === "boolean" ? row.value : fallback;
}

export async function saveSetting(db: Db, key: string, value: boolean | string): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

/** IDs of the messages the bot answered a message with; empty if it never answered. */
export async function getReplies(db: Db, userMessageId: string): Promise<string[]> {
  const [row] = await db
    .select({ replyIds: botReplies.replyIds })
    .from(botReplies)
    .where(eq(botReplies.userMessageId, userMessageId));
  return row?.replyIds ?? [];
}

export async function saveReplies(
  db: Db,
  userMessageId: string,
  channelId: string,
  replyIds: string[],
): Promise<void> {
  if (!replyIds.length) {
    await forgetReplies(db, userMessageId);
    return;
  }
  await db
    .insert(botReplies)
    .values({ userMessageId, channelId, replyIds })
    .onConflictDoUpdate({ target: botReplies.userMessageId, set: { replyIds } });
}

export async function forgetReplies(db: Db, userMessageId: string): Promise<void> {
  await db.delete(botReplies).where(eq(botReplies.userMessageId, userMessageId));
}

/** Forgets old replies: after a month nobody edits the question any more. */
export async function pruneReplies(db: Db): Promise<void> {
  const cutoff = new Date(Date.now() - REPLY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await db.delete(botReplies).where(lt(botReplies.createdAt, cutoff));
}
