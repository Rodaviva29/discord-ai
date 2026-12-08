import type { Message, PartialMessage } from "discord.js";
import { MessageType } from "discord.js";
import type { Db } from "../db/client.ts";
import { deleteMessages, saveChannel, saveMessages } from "../discord/store.ts";
import { logger } from "../logger.ts";

/**
 * Keeps the local copy of the history up to date in real time, for the listed channels
 * and their threads. The worker then reindexes the days that changed.
 */
export class HistoryRecorder {
  private readonly db: Db;
  private readonly channelIds: Set<string>;

  constructor(db: Db, channelIds: string[]) {
    this.db = db;
    this.channelIds = new Set(channelIds);
  }

  private isIndexed(message: Message | PartialMessage): boolean {
    if (this.channelIds.has(message.channelId)) return true;
    const channel = message.channel;
    return channel.isThread() && channel.parentId !== null && this.channelIds.has(channel.parentId);
  }

  async recordMessage(message: Message): Promise<void> {
    if (!this.isIndexed(message)) return;
    const isUserMessage =
      message.type === MessageType.Default || message.type === MessageType.Reply;
    if (!isUserMessage || message.author.bot || message.webhookId || !message.content.trim())
      return;
    try {
      const channel = message.channel;
      await saveChannel(this.db, {
        id: channel.id,
        name: "name" in channel && channel.name ? channel.name : channel.id,
        parentId: channel.isThread() ? channel.parentId : null,
      });
      await saveMessages(this.db, [
        {
          id: message.id,
          channelId: message.channelId,
          authorId: message.author.id,
          authorName: message.member?.displayName ?? message.author.displayName,
          content: message.content,
          replyToId: message.reference?.messageId ?? null,
          createdAt: message.createdAt,
        },
      ]);
    } catch (err) {
      logger.error({ err, messageId: message.id }, "Failed to store message in history");
    }
  }

  async recordDeletion(ids: string[]): Promise<void> {
    try {
      await deleteMessages(this.db, ids);
    } catch (err) {
      logger.error({ err }, "Failed to remove messages from history");
    }
  }
}
