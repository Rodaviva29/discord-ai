import type { Client, Message, PartialMessage } from "discord.js";
import { logger } from "../logger.ts";

const MAX_NOTES = 100;

/**
 * The owner's notes for the AI: the messages the owner writes in the notes channel.
 * Messages from anyone else in that channel are ignored, so nobody can instruct the bot this way.
 */
export class OwnerNotes {
  private notes: string[] = [];
  private readonly client: Client;
  private readonly channelId: string | undefined;
  private readonly ownerId: string;

  constructor(client: Client, channelId: string | undefined, ownerId: string) {
    this.client = client;
    this.channelId = channelId;
    this.ownerId = ownerId;
  }

  get current(): string[] {
    return this.notes;
  }

  isNotesChannel(message: Message | PartialMessage): boolean {
    return this.channelId !== undefined && message.channelId === this.channelId;
  }

  async reload(): Promise<void> {
    if (!this.channelId) return;
    try {
      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel?.isTextBased()) {
        logger.warn({ channelId: this.channelId }, "The notes channel is not a text channel");
        return;
      }
      const messages = await channel.messages.fetch({ limit: MAX_NOTES });
      this.notes = [...messages.values()]
        .filter((m) => m.author.id === this.ownerId && m.content.trim())
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
        .map((m) => m.content.trim());
      logger.info({ notes: this.notes.length }, "Owner notes loaded");
    } catch (err) {
      logger.error({ err }, "Could not read the notes channel");
    }
  }
}
