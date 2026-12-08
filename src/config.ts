import { existsSync } from "node:fs";
import { z } from "zod";
import type { Profile } from "./agent/prompt.ts";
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

export type WebSource = {
  /** Starting address; only pages on the same domain are followed. */
  url: string;
  /** "docs" is the official documentation and wins over other sources on conflict. */
  type: "docs" | "website";
};

const schema = z.object({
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
  /** Channel holding the owner's notes for the AI; only the owner's messages count. */
  NOTES_CHANNEL_ID: snowflake.optional(),
  /** Channels whose history is indexed; no other channel enters the knowledge base. */
  DISCORD_INDEX_CHANNELS: snowflakeList,
  /**
   * Channels and categories where the bot may reply. Empty allows every channel in the
   * guild. DMs are always allowed.
   */
  DISCORD_REPLY_CHANNELS: snowflakeList,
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
  ANTHROPIC_API_KEY: z.string().min(1),
  VOYAGE_API_KEY: z.string().min(1),
  AGENT_MODEL: z.string().default("claude-sonnet-5-5"),
  TRIAGE_MODEL: z.string().default("claude-haiku-5-5"),
  EMBEDDING_MODEL: z.string().default("voyage-4"),
  /** Voyage reranking model; empty turns reranking off. */
  RERANK_MODEL: z.string().default("rerank-3"),
  /** Once this daily spend (USD) is reached, the bot only answers mentions. Empty means no limit. */
  DAILY_BUDGET_USD: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().positive().optional(),
  ),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
});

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
