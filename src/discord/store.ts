import { and, asc, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { discordChannels, discordDirty, discordMessages, documents } from "../db/schema.ts";
import type { Embedder } from "../ingest/embed.ts";
import { type SourceDocument, upsertDocuments } from "../ingest/store.ts";
import { dayOf, splitConversations } from "./conversations.ts";

export type MessageRow = typeof discordMessages.$inferInsert;

export async function saveChannel(
  db: Db,
  channel: { id: string; name: string; parentId: string | null },
): Promise<void> {
  await db
    .insert(discordChannels)
    .values(channel)
    .onConflictDoUpdate({
      target: discordChannels.id,
      set: { name: channel.name, parentId: channel.parentId },
    });
}

async function markDirty(db: Db, entries: { channelId: string; day: string }[]): Promise<void> {
  if (entries.length) await db.insert(discordDirty).values(entries).onConflictDoNothing();
}

/** Stores new or edited messages and marks the affected days for reindexing. */
export async function saveMessages(db: Db, rows: MessageRow[]): Promise<void> {
  if (!rows.length) return;
  await db
    .insert(discordMessages)
    .values(rows)
    .onConflictDoUpdate({
      target: discordMessages.id,
      set: { content: sql`excluded.content`, authorName: sql`excluded.author_name` },
    });
  await markDirty(
    db,
    rows.map((row) => ({ channelId: row.channelId, day: dayOf(row.createdAt) })),
  );
}

/** Removes messages deleted on Discord; reindexing takes them out of search too. */
export async function deleteMessages(db: Db, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const removed = await db
    .delete(discordMessages)
    .where(inArray(discordMessages.id, ids))
    .returning({ channelId: discordMessages.channelId, createdAt: discordMessages.createdAt });
  await markDirty(
    db,
    removed.map((row) => ({ channelId: row.channelId, day: dayOf(row.createdAt) })),
  );
}

/**
 * Rebuilds the conversations of the marked days and updates the search index. Returns
 * how many days were processed.
 */
export async function indexDirtyDays(
  db: Db,
  embedder: Embedder,
  embeddingModel: string,
  guildId: string,
  limit = 200,
): Promise<number> {
  const dirty = await db.select().from(discordDirty).limit(limit);

  for (const { channelId, day } of dirty) {
    const start = new Date(`${day}T00:00:00.000Z`);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const [channel] = await db
      .select()
      .from(discordChannels)
      .where(eq(discordChannels.id, channelId));
    const messages = await db
      .select()
      .from(discordMessages)
      .where(
        and(
          eq(discordMessages.channelId, channelId),
          gte(discordMessages.createdAt, start),
          lt(discordMessages.createdAt, end),
        ),
      )
      .orderBy(asc(discordMessages.createdAt), asc(discordMessages.id));

    const docs: SourceDocument[] = splitConversations(messages).map((conversation) => ({
      sourceType: "discord",
      externalId: `discord:${channelId}:${conversation.firstMessageId}`,
      url: `https://discord.com/channels/${guildId}/${channelId}/${conversation.firstMessageId}`,
      title: `Discord #${channel?.name ?? channelId} · ${day}`,
      content: conversation.text,
      metadata: { channelId, day },
    }));
    await upsertDocuments(db, embedder, embeddingModel, docs);

    // Conversations of this day that no longer exist (messages deleted or regrouped).
    const keep = docs.map((doc) => doc.externalId);
    await db
      .delete(documents)
      .where(
        and(
          eq(documents.sourceType, "discord"),
          sql`${documents.metadata}->>'channelId' = ${channelId}`,
          sql`${documents.metadata}->>'day' = ${day}`,
          keep.length ? notInArray(documents.externalId, keep) : undefined,
        ),
      );

    await db
      .delete(discordDirty)
      .where(and(eq(discordDirty.channelId, channelId), eq(discordDirty.day, day)));
  }
  return dirty.length;
}
