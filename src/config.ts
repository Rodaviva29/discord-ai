import { existsSync } from "node:fs";
import { z } from "zod";
import type { Profile } from "./agent/prompt.ts";
import { PERMISSIONS } from "./bot/privileges.ts";
import { strings } from "./i18n.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID");

/** Comma-separated list of IDs, e.g. "123...,456...". */
const snowflakeList = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  )
  .pipe(z.array(snowflake));

/** Comma-separated list of values. */
const list = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
const urlList = list.pipe(z.array(z.url({ protocol: /^https?$/ })));

/** JSON array of MCP servers; tool lists are explicit, so nothing is offered by accident. */
const mcpServers = z
  .string()
  .default("[]")
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a JSON array" });
      return z.NEVER;
    }
  })
  .pipe(
    z.array(
      z
        .object({
          name: z.string().regex(/^[a-z0-9_-]{1,24}$/, "lowercase letters, digits, _ and -"),
          url: z.url({ protocol: /^https?$/ }),
          token: z.string().optional(),
          headers: z.record(z.string(), z.string()).optional(),
          public_tools: z.array(z.string()).default([]),
          team_tools: z.array(z.string()).default([]),
        })
        .transform((server) => ({
          name: server.name,
          url: server.url,
          token: server.token,
          headers: server.headers,
          publicTools: server.public_tools,
          teamTools: server.team_tools,
        })),
    ),
  );

export type WebSource = {
  /** Starting address; only pages on the same domain are followed. */
  url: string;
  /** "docs" is the official documentation and wins over other sources on conflict. */
  type: "docs" | "website";
};

const DEFAULT_DIMENSIONS = 1024;
const DEFAULT_EMBEDDING_MODEL = "voyage-4";

const baseSchema = z.object({
  /** Name of the community or product the bot serves, e.g. "Acme". */
  COMMUNITY_NAME: z.string().default("this community"),
  /** One or two sentences on what it is, written for the model. */
  COMMUNITY_DESCRIPTION: z.string().default(""),
  /** Topics the bot may also discuss beyond the product and the community. */
  EXTRA_TOPICS: z.string().default(""),
  /** Language of the bot's fixed texts (commands, fallbacks) and its default reply language. */
  BOT_LOCALE: z.enum(["en", "pt"]).default("en"),
  DISCORD_TOKEN: z.string().min(1),
  DISCORD_GUILD_ID: snowflake,
  OWNER_USER_ID: snowflake,
  /** Moderators, by user ID and by Discord role ID. */
  MODERATOR_USER_IDS: snowflakeList,
  MODERATOR_ROLE_IDS: snowflakeList,
  /** What moderators may ask for: any of pin, poll, notes, commands, mcp. The owner may do all. */
  MODERATOR_PERMISSIONS: z
    .string()
    .default("pin,poll")
    .transform((value) =>
      value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(PERMISSIONS))),
  /** MCP servers whose tools the agent may use, as a JSON array (see the README). */
  MCP_SERVERS: mcpServers,
  /** Channel holding the owner's notes for the AI; only the owner's messages count. */
  NOTES_CHANNEL_ID: snowflake.optional(),
  /** Channels whose history is indexed; no other channel enters the knowledge base. */
  DISCORD_INDEX_CHANNELS: snowflakeList,
  /**
   * Channels and categories where the bot may reply. Empty allows every channel in the
   * guild. DMs are governed by DISCORD_ALLOW_DMS.
   */
  DISCORD_REPLY_CHANNELS: snowflakeList,
  /**
   * Whether members may talk to the bot by direct message, and ask it to DM them. When
   * false it ignores members' DMs; the owner can still DM it, and still receives notes.
   */
  DISCORD_ALLOW_DMS: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** Channels and categories where the bot may reply without being mentioned. */
  DISCORD_AUTO_REPLY_CHANNELS: snowflakeList,
  /** Official documentation sites to index. */
  DOCS_URLS: urlList,
  /** Other websites to index. */
  WEBSITE_URLS: urlList,
  /** Path prefixes not to index on any site, e.g. "/stats/". */
  WEB_EXCLUDE_PATHS: list.pipe(z.array(z.string().startsWith("/"))),
  /** GitHub repositories to index, as "owner/name". */
  GITHUB_REPOS: list.pipe(z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/, "format: owner/name"))),
  /** Read-only GitHub token; without it only public repositories are read. */
  GITHUB_TOKEN: z.string().optional(),
  /** Chat model provider: Anthropic, or any OpenAI-compatible API. */
  LLM_PROVIDER: z.enum(["anthropic", "openai"]).default("anthropic"),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  /** Base URL of an OpenAI-compatible API (OpenRouter, Ollama, ...). Empty means OpenAI itself. */
  OPENAI_BASE_URL: z.url().optional(),
  /** Model that writes the answers. Defaults to Claude Sonnet on Anthropic; required otherwise. */
  AGENT_MODEL: z.string().optional(),
  /** Model that decides whether to reply uninvited. Defaults to Claude Haiku on Anthropic. */
  TRIAGE_MODEL: z.string().optional(),
  /** Embedding provider: Voyage, or any OpenAI-compatible embeddings endpoint. */
  EMBEDDING_PROVIDER: z.enum(["voyage", "openai"]).default("voyage"),
  VOYAGE_API_KEY: z.string().optional(),
  /** Key and base URL for OpenAI-compatible embeddings; default to the OPENAI_ ones. */
  EMBEDDING_API_KEY: z.string().optional(),
  EMBEDDING_BASE_URL: z.url().optional(),
  /** Defaults to voyage-4 on Voyage; required otherwise. */
  EMBEDDING_MODEL: z.string().optional(),
  /** Vector size the embedding model produces. Changing it rebuilds the knowledge base. */
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(1).max(2000).default(DEFAULT_DIMENSIONS),
  /** Voyage reranking model; needs VOYAGE_API_KEY. "off" turns reranking off. */
  RERANK_MODEL: z.string().default("rerank-3"),
  /** Once this daily spend (USD) is reached, the bot only answers mentions. Empty means no limit. */
  DAILY_BUDGET_USD: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().positive().optional(),
  ),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
});

/** Checks what each provider needs and fills in the model defaults. */
const schema = baseSchema
  .superRefine((env, ctx) => {
    const need = (ok: unknown, path: string, message: string) => {
      if (!ok) ctx.addIssue({ code: "custom", path: [path], message });
    };
    if (env.LLM_PROVIDER === "anthropic") {
      need(env.ANTHROPIC_API_KEY, "ANTHROPIC_API_KEY", "required when LLM_PROVIDER is anthropic");
    } else {
      need(
        env.OPENAI_API_KEY || env.OPENAI_BASE_URL,
        "OPENAI_API_KEY",
        "set OPENAI_API_KEY, or OPENAI_BASE_URL for a server that needs no key",
      );
      need(env.AGENT_MODEL, "AGENT_MODEL", "required when LLM_PROVIDER is openai");
      need(env.TRIAGE_MODEL, "TRIAGE_MODEL", "required when LLM_PROVIDER is openai");
    }
    if (env.EMBEDDING_PROVIDER === "voyage") {
      need(env.VOYAGE_API_KEY, "VOYAGE_API_KEY", "required when EMBEDDING_PROVIDER is voyage");
    } else {
      need(env.EMBEDDING_MODEL, "EMBEDDING_MODEL", "required when EMBEDDING_PROVIDER is openai");
      need(
        env.EMBEDDING_API_KEY ||
          env.OPENAI_API_KEY ||
          env.EMBEDDING_BASE_URL ||
          env.OPENAI_BASE_URL,
        "EMBEDDING_API_KEY",
        "set EMBEDDING_API_KEY or OPENAI_API_KEY, or a base URL for a server that needs no key",
      );
    }
  })
  .transform((env) => ({
    ...env,
    AGENT_MODEL: env.AGENT_MODEL ?? "claude-sonnet-5-5",
    TRIAGE_MODEL: env.TRIAGE_MODEL ?? "claude-haiku-5-5",
    EMBEDDING_MODEL: env.EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    RERANK_MODEL: env.RERANK_MODEL === "off" ? "" : env.RERANK_MODEL,
  }));

const embeddingSpecSchema = baseSchema
  .pick({ EMBEDDING_PROVIDER: true, EMBEDDING_MODEL: true, EMBEDDING_DIMENSIONS: true })
  .transform((env) => ({
    provider: env.EMBEDDING_PROVIDER,
    model: env.EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIMENSIONS,
  }));

const dbSchema = z
  .object({
    DATABASE_URL: z.string().optional(),
    /** The same name Coolify uses for the password it generates. */
    SERVICE_PASSWORD_POSTGRES: z.string().optional(),
    /** Old name; still accepted. */
    POSTGRES_PASSWORD: z.string().optional(),
  })
  .transform((env, ctx) => {
    if (env.DATABASE_URL) return env.DATABASE_URL;
    const password = env.SERVICE_PASSWORD_POSTGRES ?? env.POSTGRES_PASSWORD;
    if (password) return `postgres://bot:${encodeURIComponent(password)}@localhost:5432/bot`;
    ctx.addIssue({
      code: "custom",
      message: "set DATABASE_URL or SERVICE_PASSWORD_POSTGRES",
    });
    return z.NEVER;
  });

function parse<T>(s: z.ZodType<T>, what: string): T {
  // Empty variables ("X=") count as not set.
  const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ""));
  const result = s.safeParse(env);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  ${i.path.join(".") || what}: ${i.message}`);
  throw new Error(`Invalid configuration (.env):\n${lines.join("\n")}`);
}

/** Only the database connection; used by migrations, which don't need the API keys. */
export function loadDatabaseUrl(): string {
  return parse(dbSchema, "database");
}

/**
 * Which embeddings the index holds. Read on its own by the migrations, which rebuild the
 * index when it changes and do not need the API keys.
 */
export function loadEmbeddingSpec() {
  return parse(embeddingSpecSchema, "embeddings");
}

export type Config = z.infer<typeof schema> & { DATABASE_URL: string };

/** What the bot is for, as handed to the agent and the triage. */
export function communityProfile(config: Config): Profile {
  return {
    name: config.COMMUNITY_NAME,
    description: config.COMMUNITY_DESCRIPTION,
    extraTopics: config.EXTRA_TOPICS,
    language: strings(config.BOT_LOCALE).language,
  };
}

/** Sites to crawl, each with its type. */
export function webSources(config: Config): WebSource[] {
  return [
    ...config.DOCS_URLS.map((url) => ({ url, type: "docs" as const })),
    ...config.WEBSITE_URLS.map((url) => ({ url, type: "website" as const })),
  ];
}

export function loadConfig(): Config {
  return { ...parse(schema, "config"), DATABASE_URL: loadDatabaseUrl() };
}
