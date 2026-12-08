import type { Client, Message, PartialMessage } from "discord.js";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { settings } from "../db/schema.ts";
import { logger } from "../logger.ts";

const MAX_NOTES = 100;
const RETRACTED_KEY = "retracted_notes";
/** How many withdrawn notes are remembered, and for how long. */
const MAX_RETRACTED = 20;
const RETRACTED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type Retracted = { text: string; at: number };

/** Notes present before a reload and gone after it, and so withdrawn by the owner. */
export function removedNotes(before: string[], after: string[]): string[] {
  const remaining = new Set(after);
  return before.filter((note) => !remaining.has(note));
}

/**
 * The owner's notes for the AI: the messages the owner writes in the notes channel, and
 * the ones the bot posts there when the owner tells it to remember something. Messages
 * from anyone else in that channel are ignored, so nobody can instruct the bot this way.
 *
 * Deleting a note withdraws it. What it said may still be in the chat history or in the
 * bot's earlier answers, so withdrawn notes are remembered for a while and handed to the
 * agent as things it must no longer state.
 */
export class OwnerNotes {
  private notes: string[] = [];
  private withdrawn: Retracted[] = [];
  private readonly client: Client;
  private readonly db: Db;
  private readonly channelId: string | undefined;
  private readonly ownerId: string;

  constructor(client: Client, db: Db, channelId: string | undefined, ownerId: string) {
    this.client = client;
    this.db = db;
    this.channelId = channelId;
    this.ownerId = ownerId;
  }

  get current(): string[] {
    return this.notes;
  }

  /** Notes the owner deleted recently. */
  get retracted(): string[] {
    return this.withdrawn.map((entry) => entry.text);
  }

  /** Whether a notes channel is configured. */
  get enabled(): boolean {
    return this.channelId !== undefined;
  }

  /** Posts a note in the notes channel so it becomes one of the owner's notes. */
  async add(text: string): Promise<void> {
    if (!this.channelId) throw new Error("No notes channel is configured");
    const channel = await this.client.channels.fetch(this.channelId);
    if (!channel?.isSendable()) throw new Error("The bot cannot write in the notes channel");
    await channel.send(text);
    await this.reload();
  }

  /** The owner, and the bot itself: it only posts here on the owner's request. */
  private isTrusted(authorId: string): boolean {
    return authorId === this.ownerId || authorId === this.client.user?.id;
  }

  isNotesChannel(message: Message | PartialMessage): boolean {
    return this.channelId !== undefined && message.channelId === this.channelId;
  }

  /** Loads the withdrawn notes kept from earlier runs. Call once on startup. */
  async loadRetracted(): Promise<void> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, RETRACTED_KEY));
    const stored = Array.isArray(row?.value) ? (row.value as Retracted[]) : [];
    this.withdrawn = stored.filter(
      (entry) => typeof entry?.text === "string" && typeof entry?.at === "number",
    );
  }

  private async saveRetracted(): Promise<void> {
    const cutoff = Date.now() - RETRACTED_TTL_MS;
    const current = new Set(this.notes);
    // A note written again is no longer withdrawn.
    this.withdrawn = this.withdrawn
      .filter((entry) => entry.at >= cutoff && !current.has(entry.text))
      .slice(-MAX_RETRACTED);
    await this.db
      .insert(settings)
      .values({ key: RETRACTED_KEY, value: this.withdrawn })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: this.withdrawn, updatedAt: new Date() },
      });
  }

  /**
   * Reads the notes channel again. With `afterDeletion`, notes that disappeared are
   * recorded as withdrawn; an edit is not a withdrawal, the new text simply replaces the old.
   */
  async reload(options: { afterDeletion?: boolean } = {}): Promise<void> {
    if (!this.channelId) return;
    try {
      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel?.isTextBased()) {
        logger.warn({ channelId: this.channelId }, "The notes channel is not a text channel");
        return;
      }
      const before = this.notes;
      const messages = await channel.messages.fetch({ limit: MAX_NOTES });
      this.notes = [...messages.values()]
        .filter((m) => this.isTrusted(m.author.id) && m.content.trim())
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
        .map((m) => m.content.trim());

      const removed = options.afterDeletion ? removedNotes(before, this.notes) : [];
      for (const text of removed) this.withdrawn.push({ text, at: Date.now() });
      await this.saveRetracted();
      logger.info(
        { notes: this.notes.length, retracted: this.withdrawn.length },
        "Owner notes loaded",
      );
    } catch (err) {
      logger.error({ err }, "Could not read the notes channel");
    }
  }
}
