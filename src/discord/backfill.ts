import {
  type APIChannel,
  type APIMessage,
  type APIThreadChannel,
  ChannelType,
  MessageType,
  REST,
  Routes,
} from "discord.js";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { discordChannels, discordMessages } from "../db/schema.ts";
import { logger } from "../logger.ts";
import { type MessageRow, saveChannel, saveMessages } from "./store.ts";

const PAGE = 100;

/** Converts an API message into a row to store; null if it should not be indexed. */
export function toRow(message: APIMessage): MessageRow | null {
  const isUserMessage = message.type === MessageType.Default || message.type === MessageType.Reply;
  if (!isUserMessage || message.author.bot || message.webhook_id || !message.content.trim()) {
    return null;
  }
  return {
    id: message.id,
    channelId: message.channel_id,
    authorId: message.author.id,
    authorName: message.author.global_name ?? message.author.username,
    content: message.content,
    replyToId: message.message_reference?.message_id ?? null,
    createdAt: new Date(message.timestamp),
  };
}

async function fetchPage(
  rest: REST,
  channelId: string,
  cursor: { before?: string; after?: string },
): Promise<APIMessage[]> {
  const query = new URLSearchParams({ limit: String(PAGE), ...cursor });
  return (await rest.get(Routes.channelMessages(channelId), { query })) as APIMessage[];
}

function maxId(ids: string[]): string | undefined {
  return ids.reduce<string | undefined>(
    (max, id) => (max === undefined || BigInt(id) > BigInt(max) ? id : max),
    undefined,
  );
}

function minId(ids: string[]): string | undefined {
  return ids.reduce<string | undefined>(
    (min, id) => (min === undefined || BigInt(id) < BigInt(min) ? id : min),
    undefined,
  );
}

/** Messages posted after the newest one we already have (the bot was offline). */
async function syncForward(db: Db, rest: REST, channelId: string): Promise<number> {
  const [newest] = await db
    .select({ id: sql<string | null>`max(${discordMessages.id}::bigint)::text` })
    .from(discordMessages)
    .where(eq(discordMessages.channelId, channelId));
  let after = newest?.id ?? undefined;
  if (!after) return 0;

  let saved = 0;
  for (;;) {
    const page = await fetchPage(rest, channelId, { after });
    const rows = page.map(toRow).filter((row) => row !== null);
    await saveMessages(db, rows);
    saved += rows.length;
    after = maxId(page.map((m) => m.id)) ?? after;
    if (page.length < PAGE) return saved;
  }
}

/** Imports history backwards, from where it stopped last time. */
async function syncBackward(db: Db, rest: REST, channelId: string): Promise<number> {
  const [state] = await db.select().from(discordChannels).where(eq(discordChannels.id, channelId));
  if (!state || state.backfillDone) return 0;

  let before = state.oldestId ?? undefined;
  let saved = 0;
  for (;;) {
    const page = await fetchPage(rest, channelId, before ? { before } : {});
    const rows = page.map(toRow).filter((row) => row !== null);
    await saveMessages(db, rows);
    saved += rows.length;
    before = minId(page.map((m) => m.id)) ?? before;
    const done = page.length < PAGE;
    await db
      .update(discordChannels)
      .set({ oldestId: before ?? null, backfillDone: done })
      .where(eq(discordChannels.id, channelId));
    if (done) return saved;
  }
}

/** Active and archived (public) threads of a channel. */
async function listThreads(rest: REST, guildId: string, parentId: string): Promise<APIChannel[]> {
  const active = (await rest.get(Routes.guildActiveThreads(guildId))) as {
    threads: APIThreadChannel[];
  };
  const threads: APIChannel[] = active.threads.filter((t) => t.parent_id === parentId);

  let before: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: "100" });
    if (before) query.set("before", before);
    const page = (await rest.get(Routes.channelThreads(parentId, "public"), { query })) as {
      threads: APIThreadChannel[];
      has_more: boolean;
    };
    threads.push(...page.threads);
    before = page.threads.at(-1)?.thread_metadata?.archive_timestamp;
    if (!page.has_more || !before) return threads;
  }
}

/**
 * Syncs the history of the configured channels and their threads. It is resumable: if
 * interrupted, the next run carries on from where this one stopped.
 */
export async function syncDiscordHistory(
  db: Db,
  token: string,
  guildId: string,
  channelIds: string[],
): Promise<{ channels: number; messages: number }> {
  const rest = new REST().setToken(token);
  const stats = { channels: 0, messages: 0 };

  for (const channelId of channelIds) {
    try {
      const channel = (await rest.get(Routes.channel(channelId))) as APIChannel;
      if (!("guild_id" in channel) || channel.guild_id !== guildId) {
        logger.warn({ channelId }, "Channel outside the configured guild; skipped");
        continue;
      }
      const targets: { id: string; name: string; parentId: string | null }[] = [];
      // Forum channels have no messages of their own, only threads.
      if (channel.type !== ChannelType.GuildForum && channel.type !== ChannelType.GuildMedia) {
        const name = "name" in channel && channel.name ? channel.name : channelId;
        targets.push({ id: channelId, name, parentId: null });
      }
      for (const thread of await listThreads(rest, guildId, channelId)) {
        targets.push({ id: thread.id, name: thread.name ?? thread.id, parentId: channelId });
      }

      for (const target of targets) {
        await saveChannel(db, target);
        const saved =
          (await syncForward(db, rest, target.id)) + (await syncBackward(db, rest, target.id));
        stats.channels++;
        stats.messages += saved;
        if (saved) logger.info({ channel: target.name, messages: saved }, "History synced");
      }
    } catch (err) {
      logger.error({ err, channelId }, "Failed to sync channel history");
    }
  }
  return stats;
}
