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

/** Offered only to the owner, and only when a notes channel is configured. */
const saveNoteTool: LlmTool = {
  name: "save_note",
  description:
    "Saves a note from the owner as a standing instruction or fact for you, by posting it in the owner's notes channel. From then on it is part of your notes in every conversation. Use it when the owner tells you something to remember, gives you a new fact or corrects you. Write the note as one self-contained statement that makes sense without this conversation (include names and dates in full), in the owner's language.",
  parameters: {
    type: "object",
    properties: { note: { type: "string", description: "The note, as a standalone statement." } },
    required: ["note"],
    additionalProperties: false,
  },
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
  /** Present only when the person talking is the owner and a notes channel exists. */
  saveNote?: (text: string) => Promise<string>;
};

/** A single Unicode emoji, with optional modifiers (skin tone, ZWJ sequences). */
export function isSingleEmoji(value: string): boolean {
  return /^\p{Extended_Pictographic}(\p{Emoji_Modifier}|️|‍\p{Extended_Pictographic})*$/u.test(
    value.trim(),
  );
}

export function toolsFor(actions: AgentActions | undefined): LlmTool[] {
  if (!actions) return searchTools;
  return [
    ...searchTools,
    ...actionTools.filter((tool) => tool.name !== "send_self_dm" || actions.sendSelfDm),
    ...(actions.saveNote ? [saveNoteTool] : []),
  ];
}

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

export type ToolContext = { db: Db; embedder: Embedder; actions?: AgentActions };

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
    if (name === "save_note" && ctx.actions.saveNote) {
      return ctx.actions.saveNote(noteInput.parse(input).note);
    }
    if (name === "react") return ctx.actions.react(reactInput.parse(input).emoji.trim());
    if (name === "fix_message") {
      const { message_id, new_text } = editInput.parse(input);
      return ctx.actions.editOwnMessage(message_id, new_text);
    }
  }

  throw new Error(`Unknown tool: ${name}`);
}
