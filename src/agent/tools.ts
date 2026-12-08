import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.ts";
import { chunks, documents } from "../db/schema.ts";
import type { Embedder } from "../ingest/embed.ts";
import type { LlmTool } from "../llm/types.ts";
import { hybridSearch } from "../search/hybrid.ts";

const SOURCES = ["docs", "website", "discord", "github"] as const;
const MAX_DOCUMENT_CHARS = 20_000;

const searchTools: LlmTool[] = [
  {
    name: "search",
    description:
      "Searches the community's knowledge base (documentation, website, Discord history, GitHub) and returns the most relevant excerpts, each with its document ID and link. Use a sentence or the keywords of the question; it works in any language.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for." },
        sources: {
          type: "array",
          items: { type: "string", enum: [...SOURCES] },
          description: "Restrict the search to these sources. Empty searches all of them.",
        },
      },
      required: ["query", "sources"],
      additionalProperties: false,
    },
  },
  {
    name: "open_document",
    description:
      "Returns the full text of a document, given the ID from the search results. Use it when an excerpt is cut off or you need the rest of the page.",
    parameters: {
      type: "object",
      properties: { document_id: { type: "integer" } },
      required: ["document_id"],
      additionalProperties: false,
    },
  },
];

const actionTools: LlmTool[] = [
  {
    name: "send_owner_note",
    description:
      "Sends a private message to the owner on behalf of the person talking to you. Use it only when the person explicitly asks to pass on a message, report something to the team or reach the owner. The owner receives the person's name and a link to the message; write the note in full and faithful to what was asked.",
    parameters: {
      type: "object",
      properties: { note: { type: "string", description: "The text to deliver to the owner." } },
      required: ["note"],
      additionalProperties: false,
    },
  },
  {
    name: "send_self_dm",
    description:
      "Sends a private message to the person talking to you. Use it only when they explicitly ask to receive something by DM. It cannot send DMs to anyone else.",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string", description: "The DM text (max. 2000 characters)." },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    name: "fix_message",
    description:
      "Replaces the text of one of your earlier messages in this channel, given the ID shown in the channel history. Use it when you realize you gave a wrong or incomplete answer: correct the original message and say in a few words that you corrected it.",
    parameters: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "ID of your message to correct." },
        new_text: {
          type: "string",
          description: "The full corrected text (max. 2000 characters).",
        },
      },
      required: ["message_id", "new_text"],
      additionalProperties: false,
    },
  },
  {
    name: "react",
    description:
      "Reacts with an emoji to the message you are answering. Use a single Unicode emoji.",
    parameters: {
      type: "object",
      properties: { emoji: { type: "string", description: "One Unicode emoji." } },
      required: ["emoji"],
      additionalProperties: false,
    },
  },
];

/** Offered to team members allowed to save notes, when a notes channel is configured. */
const saveNoteTool: LlmTool = {
  name: "save_note",
  description:
    "Saves a note as a standing instruction or fact for you, by posting it in the team's notes channel. From then on it is part of your notes in every conversation. Use it when a team member tells you something to remember, gives you a new fact or corrects you. Write the note as one self-contained statement that makes sense without this conversation (include names and dates in full), in the language they wrote in.",
  parameters: {
    type: "object",
    properties: { note: { type: "string", description: "The note, as a standalone statement." } },
    required: ["note"],
    additionalProperties: false,
  },
};

/** Offered to team members allowed to pin. */
const pinTool: LlmTool = {
  name: "pin_message",
  description:
    'Pins or unpins a message. Use it when a team member asks you to pin something. The message ID comes from the conversation: the ID of their own message, the ID of the message they are replying to, an ID shown in the channel history, or an ID or message link they write out. A Discord message link has the form https://discord.com/channels/<server>/<channel>/<message>: take the message ID from the last part and the channel ID from the part before it. When they say "pin this" while replying to a message, pin the message they replied to.',
  parameters: {
    type: "object",
    properties: {
      message_id: { type: "string", description: "ID of the message to pin or unpin." },
      channel_id: {
        type: ["string", "null"],
        description:
          "ID of the channel the message is in, when it comes from a message link to another channel. null for the current channel.",
      },
      pin: { type: "boolean", description: "true to pin, false to unpin." },
    },
    required: ["message_id", "channel_id", "pin"],
    additionalProperties: false,
  },
};

/** Offered to team members allowed to create polls. */
const pollTool: LlmTool = {
  name: "create_poll",
  description:
    "Creates a native Discord poll in this channel. Use it when a team member asks for a poll. Write the question and the options in the language they wrote in. If they do not say how long it should run, use 24 hours; if they do not say whether several options can be picked, use false.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", description: "The poll question (max. 300 characters)." },
      options: {
        type: "array",
        items: { type: "string" },
        description: "Between 2 and 10 answer options, each at most 55 characters.",
      },
      duration_hours: {
        type: "integer",
        description: "How long the poll stays open, in hours: from 1 to 768 (32 days).",
      },
      allow_multiple: { type: "boolean", description: "Whether voters may pick several options." },
    },
    required: ["question", "options", "duration_hours", "allow_multiple"],
    additionalProperties: false,
  },
};

/**
 * Tools that come from outside the bot, such as the ones of connected MCP servers. The
 * caller decides which of them a given conversation may use.
 */
export type ExtraTools = {
  tools: LlmTool[];
  call(name: string, input: unknown): Promise<string>;
};

export type PollRequest = {
  question: string;
  options: string[];
  durationHours: number;
  allowMultiple: boolean;
};

/**
 * Actions with an effect outside the conversation. The recipient is never chosen by the
 * model: whoever implements these functions fixes the owner and the message author.
 */
export type AgentActions = {
  sendOwnerNote(text: string): Promise<string>;
  /** Absent when direct messages with members are turned off. */
  sendSelfDm?: (text: string) => Promise<string>;
  editOwnMessage(messageId: string, text: string): Promise<string>;
  react(emoji: string): Promise<string>;
  /** Present only for team members allowed to save notes, when a notes channel exists. */
  saveNote?: (text: string) => Promise<string>;
  /** Present only for team members allowed to pin. */
  pinMessage?: (messageId: string, pin: boolean, channelId: string | null) => Promise<string>;
  /** Present only for team members allowed to create polls. */
  createPoll?: (poll: PollRequest) => Promise<string>;
};

/** A single Unicode emoji, with optional modifiers (skin tone, ZWJ sequences). */
export function isSingleEmoji(value: string): boolean {
  return /^\p{Extended_Pictographic}(\p{Emoji_Modifier}|️|‍\p{Extended_Pictographic})*$/u.test(
    value.trim(),
  );
}

export function toolsFor(actions: AgentActions | undefined, extra?: ExtraTools): LlmTool[] {
  const extraTools = extra?.tools ?? [];
  if (!actions) return [...searchTools, ...extraTools];
  return [
    ...searchTools,
    ...actionTools.filter((tool) => tool.name !== "send_self_dm" || actions.sendSelfDm),
    ...(actions.saveNote ? [saveNoteTool] : []),
    ...(actions.pinMessage ? [pinTool] : []),
    ...(actions.createPoll ? [pollTool] : []),
    ...extraTools,
  ];
}

const snowflake = z.string().regex(/^\d+$/);
const pinInput = z.object({
  message_id: snowflake,
  channel_id: snowflake.nullable(),
  pin: z.boolean(),
});
const pollInput = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(55)).min(2).max(10),
  duration_hours: z.number().int().min(1).max(768),
  allow_multiple: z.boolean(),
});
const noteInput = z.object({ note: z.string().min(1) });
const dmInput = z.object({ message: z.string().min(1).max(2000) });
const editInput = z.object({
  message_id: z.string().regex(/^\d+$/),
  new_text: z.string().min(1).max(2000),
});
const reactInput = z.object({
  emoji: z.string().refine(isSingleEmoji, "must be a single emoji"),
});
const searchInput = z.object({ query: z.string().min(1), sources: z.array(z.enum(SOURCES)) });
const openInput = z.object({ document_id: z.number().int() });

export type ToolContext = {
  db: Db;
  embedder: Embedder;
  actions?: AgentActions;
  extra?: ExtraTools;
};

/** Runs a tool and returns the text to hand back to the model. Errors are thrown. */
export async function runTool(ctx: ToolContext, name: string, input: unknown): Promise<string> {
  if (name === "search") {
    const { query, sources } = searchInput.parse(input);
    const results = await hybridSearch(ctx.db, ctx.embedder, query, { sources });
    if (!results.length) return "No results.";
    return results
      .map(
        (r) =>
          `<result document_id="${r.documentId}" source="${r.sourceType}" link="${r.url ?? ""}">\n${r.content}\n</result>`,
      )
      .join("\n\n");
  }

  if (name === "open_document") {
    const { document_id } = openInput.parse(input);
    const [doc] = await ctx.db.select().from(documents).where(eq(documents.id, document_id));
    if (!doc) return "There is no document with that ID.";
    const parts = await ctx.db
      .select({ content: chunks.content })
      .from(chunks)
      .where(eq(chunks.documentId, document_id))
      .orderBy(asc(chunks.ordinal));
    const text = parts.map((p) => p.content).join("\n\n");
    const body =
      text.length > MAX_DOCUMENT_CHARS
        ? `${text.slice(0, MAX_DOCUMENT_CHARS)}\n\n[document cut: ${text.length} characters in total]`
        : text;
    return `<document source="${doc.sourceType}" link="${doc.url ?? ""}" title="${doc.title ?? ""}">\n${body}\n</document>`;
  }

  if (ctx.actions) {
    if (name === "send_owner_note") return ctx.actions.sendOwnerNote(noteInput.parse(input).note);
    if (name === "send_self_dm" && ctx.actions.sendSelfDm) {
      return ctx.actions.sendSelfDm(dmInput.parse(input).message);
    }
    if (name === "pin_message" && ctx.actions.pinMessage) {
      const { message_id, channel_id, pin } = pinInput.parse(input);
      return ctx.actions.pinMessage(message_id, pin, channel_id);
    }
    if (name === "create_poll" && ctx.actions.createPoll) {
      const poll = pollInput.parse(input);
      return ctx.actions.createPoll({
        question: poll.question,
        options: poll.options,
        durationHours: poll.duration_hours,
        allowMultiple: poll.allow_multiple,
      });
    }
    if (name === "save_note" && ctx.actions.saveNote) {
      return ctx.actions.saveNote(noteInput.parse(input).note);
    }
    if (name === "react") return ctx.actions.react(reactInput.parse(input).emoji.trim());
    if (name === "fix_message") {
      const { message_id, new_text } = editInput.parse(input);
      return ctx.actions.editOwnMessage(message_id, new_text);
    }
  }

  if (ctx.extra?.tools.some((tool) => tool.name === name)) return ctx.extra.call(name, input);

  throw new Error(`Unknown tool: ${name}`);
}
