import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

/**
 * Vector size the migrations create the column with. EMBEDDING_DIMENSIONS can resize it
 * on startup (see src/db/migrate.ts).
 */
export const EMBEDDING_DIMENSIONS = 1024;

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const sourceType = pgEnum("source_type", ["discord", "docs", "website", "github"]);

/** One unit of content from a source: a page, a Discord conversation, an issue, etc. */
export const documents = pgTable(
  "documents",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    sourceType: sourceType("source_type").notNull(),
    /** Stable identifier within the source (URL, thread ID, "repo#123"). */
    externalId: text("external_id").notNull(),
    url: text("url"),
    title: text("title"),
    /** Content hash, so embeddings are only regenerated when the content changes. */
    contentHash: text("content_hash").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    sourceUpdatedAt: timestamptz("source_updated_at"),
    /** Last time ingestion found this document at its source. */
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("documents_source_external_idx").on(t.sourceType, t.externalId)],
);

export const chunks = pgTable(
  "chunks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    documentId: bigint("document_id", { mode: "number" })
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    /** "simple" configuration: content mixes languages, so no single stemmer fits. */
    tsv: tsvector("tsv").generatedAlwaysAs(sql`to_tsvector('simple', content)`),
  },
  (t) => [
    uniqueIndex("chunks_document_ordinal_idx").on(t.documentId, t.ordinal),
    index("chunks_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("chunks_tsv_idx").using("gin", t.tsv),
  ],
);

/** Log of every bot action with an external effect (DMs, owner notes, edits). */
export const actionLog = pgTable(
  "action_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    action: text("action").notNull(),
    requestedBy: text("requested_by").notNull(),
    channelId: text("channel_id"),
    messageId: text("message_id"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [index("action_log_user_time_idx").on(t.requestedBy, t.action, t.createdAt)],
);

/** Tokens spent per model call, to keep track of costs. */
export const usageLog = pgTable(
  "usage_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    purpose: text("purpose").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [index("usage_log_time_idx").on(t.createdAt)],
);

/** Discord channels and threads whose history is indexed, with their import state. */
export const discordChannels = pgTable("discord_channels", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Channel the thread belongs to; null for regular channels. */
  parentId: text("parent_id"),
  /** Oldest message imported so far; the import carries on backwards from here. */
  oldestId: text("oldest_id"),
  backfillDone: boolean("backfill_done").notNull().default(false),
});

/** Copy of the messages in indexed channels, from which conversations are built. */
export const discordMessages = pgTable(
  "discord_messages",
  {
    id: text("id").primaryKey(),
    channelId: text("channel_id").notNull(),
    authorId: text("author_id").notNull(),
    authorName: text("author_name").notNull(),
    content: text("content").notNull(),
    replyToId: text("reply_to_id"),
    createdAt: timestamptz("created_at").notNull(),
  },
  (t) => [index("discord_messages_channel_time_idx").on(t.channelId, t.createdAt)],
);

/** Days of a channel with new, edited or deleted messages, waiting to be reindexed. */
export const discordDirty = pgTable(
  "discord_dirty",
  {
    channelId: text("channel_id").notNull(),
    /** Day in UTC, as YYYY-MM-DD. */
    day: text("day").notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.day] })],
);

/** Settings that can change while running (for example, the reply style). */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

/**
 * The bot's replies to each message, so it can correct them when the question is edited
 * and delete them when the question is deleted, even after a restart.
 */
export const botReplies = pgTable(
  "bot_replies",
  {
    userMessageId: text("user_message_id").primaryKey(),
    channelId: text("channel_id").notNull(),
    replyIds: jsonb("reply_ids").$type<string[]>().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [index("bot_replies_time_idx").on(t.createdAt)],
);
