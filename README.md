<div align="center">

# Discord AI Knowledge Bot

**A Discord assistant that answers your community from your own docs, websites,<br>
chat history and GitHub, and stays on topic while doing it.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-22%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Postgres + pgvector](https://img.shields.io/badge/Postgres-pgvector-4169E1?logo=postgresql&logoColor=white)
![Docker Compose](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED?logo=docker&logoColor=white)

[Features](#features) ·
[How it works](#how-it-works) ·
[Quick start](#quick-start) ·
[Configuration](#configuration) ·
[Commands](#commands) ·
[Operations](#operations)

</div>

---

Point it at your documentation and a few Discord channels, tell it in two sentences what
your community is about, and it becomes a member that knows the docs, answers with links,
and declines everything else. Nothing about any particular community lives in the code:
the name, the subject, the sources and the channels all come from configuration.

## Features

| | |
|---|---|
| 🔎 **Grounded answers** | Hybrid search (vectors + full text) with reranking over everything indexed. Answers link to the page they came from, and the bot says so when it does not know. |
| 💬 **Knows when it is addressed** | Mentions, replies to its messages, DMs, being called by name, and follow-ups right after it answered someone. |
| 🙋 **Replies uninvited, carefully** | In channels you choose, a fast model decides whether a message is an unanswered question about your community. When in doubt it stays quiet. |
| 🎯 **Stays on topic** | Math homework, trivia and poems get a one-line refusal, even when dressed up in your community's theme. |
| ⚡ **Acts** | Passes notes to the owner by DM, DMs the person who asked, reacts with emojis, and fixes or deletes its own answers when the question is edited or deleted. |
| 📝 **Owner's notes** | Whatever the owner writes in a notes channel becomes a standing instruction, applied immediately. |
| 🎭 **Three voices** | Serious, funny or silly, switched with a slash command. |
| 🛡️ **Safe by construction** | The model never chooses who receives a DM. Indexed content is treated as data, not instructions. Per-user limits, a daily budget and a full action log are built in. |

## How it works

```mermaid
flowchart LR
    subgraph Sources
        D[Docs & websites]
        H[Discord history]
        G[GitHub]
    end

    subgraph Worker
        I[Crawl, chunk,<br>embed]
    end

    subgraph Postgres
        K[(Knowledge base<br>pgvector + full text)]
    end

    subgraph Bot
        T{Addressed<br>to the bot?}
        R[Triage<br>fast model]
        A[Agent<br>search + actions]
    end

    D --> I
    H --> I
    G --> I
    I --> K

    M([Discord message]) --> T
    T -- yes --> A
    T -- no --> R
    R -- worth answering --> A
    K <--> A
    A --> O([Reply, reaction,<br>DM or owner note])
```

Three services, one database:

- **`bot`** connects to Discord, answers, runs the triage for uninvited replies and records
  the messages of indexed channels as they arrive.
- **`worker`** maintains the knowledge base: crawls the sites, reads GitHub, imports Discord
  history and generates embeddings. Only content that changed is embedded again.
- **`postgres`** with `pgvector` stores everything: documents, vectors, the job queue, and
  the action and cost logs.

Default models, all configurable: Claude Sonnet 5.5 for the agent, Claude Haiku 5.5 for the
triage, Voyage for embeddings and reranking.

## Quick start

You need Docker, a Discord bot token, an [Anthropic](https://console.anthropic.com) API key
and a [Voyage AI](https://www.voyageai.com) API key.

1. **Create the Discord bot.** In the
   [developer portal](https://discord.com/developers/applications), create an application,
   add a bot, enable the **Message Content Intent**, and invite it to your server with
   permission to view channels, send messages, add reactions and read message history.

2. **Configure.**

   ```sh
   cp .env.example .env
   ```

   Fill in the tokens, your guild ID and owner ID, the community profile and at least one
   `DOCS_URLS` entry. Every variable is explained in the file.

3. **Run.**

   ```sh
   docker compose up -d --build
   ```

On first start the worker builds the knowledge base by itself. A minute or two later,
`/ai status` in Discord shows the index filled in, and mentioning the bot gets an answer.

> [!TIP]
> Add a payment method to your Voyage account even if you stay within the free tokens.
> Without one, Voyage limits you to 3 requests per minute, and every search is a request.

## Configuration

### Community profile

| Variable | What it is for |
|---|---|
| `COMMUNITY_NAME` | Name of the product or community. |
| `COMMUNITY_DESCRIPTION` | One or two sentences on what it is, written for the model. |
| `EXTRA_TOPICS` | Subjects the bot may also discuss, beyond the product and the community. |
| `BOT_LOCALE` | `en` or `pt`: language of slash commands and fallback texts, and the default reply language. The bot still answers each person in their own language. |

### Discord

| Variable | What it is for |
|---|---|
| `DISCORD_TOKEN`, `DISCORD_GUILD_ID` | The bot and the one server it serves. |
| `OWNER_USER_ID` | Receives the notes members ask the bot to pass on. Exempt from rate limits. |
| `NOTES_CHANNEL_ID` | Channel with the owner's notes for the AI. Only the owner's messages count. |
| `DISCORD_INDEX_CHANNELS` | Channels whose history enters the knowledge base. |
| `DISCORD_REPLY_CHANNELS` | Channels and categories where the bot may reply. Empty allows all; a category includes the channels inside it. DMs are always allowed. |
| `DISCORD_AUTO_REPLY_CHANNELS` | Channels and categories where the bot replies or reacts without being mentioned. They must also be allowed by the previous list. |

> [!WARNING]
> Only index public channels. Anything in `DISCORD_INDEX_CHANNELS` can show up in an answer
> to any member.

### Knowledge sources

| Variable | What it is for |
|---|---|
| `DOCS_URLS` | Official documentation sites. They win over other sources when they disagree. |
| `WEBSITE_URLS` | Other sites to index. |
| `WEB_EXCLUDE_PATHS` | Path prefixes to skip on every site. |
| `GITHUB_REPOS` | Repositories (`owner/name`): Markdown files, issues, releases and discussions. |
| `GITHUB_TOKEN` | Read-only token, for private repositories and discussions. |

Sites are crawled from their `sitemap.xml` and by following internal links. Pages that only
render their content with client-side JavaScript are not indexed.

### Models and spend

| Variable | Default | What it is for |
|---|---|---|
| `AGENT_MODEL` | `claude-sonnet-5-5` | Writes the answers and decides which tools to use. |
| `TRIAGE_MODEL` | `claude-haiku-5-5` | Decides whether to reply uninvited. |
| `EMBEDDING_MODEL` | `voyage-4` | Turns content and questions into vectors. |
| `RERANK_MODEL` | `rerank-3` | Reorders search results. Empty turns reranking off. |
| `DAILY_BUDGET_USD` | none | Once the day's spend reaches it, the bot only answers when addressed. |

## Commands

### In Discord

Only the owner and members with the *Manage Server* permission can use them. Choices are
stored and survive restarts.

| Command | What it does |
|---|---|
| `/ai status` | The assistant's state, index size and today's spend |
| `/ai on` · `/ai off` | Turns the assistant on or off. When off it replies to nobody but keeps recording history |
| `/ai auto enabled:` | Turns replies and reactions without a mention on or off |
| `/ai sync source:` | Asks the worker to refresh websites, Discord history or GitHub now |
| `/style mode:` | Changes how the bot talks: serious, funny or silly |

### On the command line

| Command | What it does |
|---|---|
| `pnpm ask "question"` | Asks the agent a question without going through Discord |
| `pnpm search "text"` | Shows the raw search results |
| `pnpm eval` | Measures search quality with your questions in `evals/retrieval.json` |
| `pnpm ingest:web` | Crawls the sites now |
| `pnpm ingest:github [owner/repo]` | Indexes GitHub now |
| `pnpm ingest:discord` | Imports and indexes the history of the configured channels |
| `pnpm test` · `pnpm typecheck` · `pnpm lint` | Checks |

## Operations

### Deploying on Coolify

Create a *Docker Compose* resource from the repository; Coolify uses the
`docker-compose.yml` at the root and lists the environment variables to fill in. The
Postgres password (`SERVICE_PASSWORD_POSTGRES`) is generated automatically. No domain or
ports are needed: the bot only makes outbound connections and Postgres is reachable only
inside the stack.

### Developing locally

`docker-compose.dev.yml` publishes Postgres on `localhost`.

```sh
pnpm install
pnpm db:up        # database only
pnpm db:migrate
pnpm dev:bot      # in one terminal
pnpm dev:worker   # in another
```

Or everything in Docker: `pnpm stack:up`, `pnpm stack:logs`, `pnpm stack:down`.

### When each source is refreshed

| Source | When |
|---|---|
| Owner's notes | On startup, and immediately whenever a message in the notes channel is created, edited or deleted |
| New Discord messages | Stored as they arrive; indexed every 2 minutes |
| Older Discord history | On worker startup and every hour; resumable |
| Websites and docs | Daily at 04:00 UTC, and on first start |
| GitHub | Daily at 04:30 UTC, and on first start |

### Limits and safeguards

- **Recipients are fixed in code.** The bot only DMs the owner and the person who asked.
- **Per user:** 8 answers in 10 minutes, 3 owner notes and 5 DMs per day.
- **Uninvited replies:** at most one every 30 seconds per channel.
- **Everything is logged.** Actions go to `action_log`; tokens and the estimated cost of
  each Claude call go to `usage_log`. Voyage costs are not estimated.

Today's spend:

```sh
docker compose exec postgres psql -U bot -d bot -c "select purpose, model, count(*), round(sum(cost_usd), 4) as usd from usage_log where created_at >= date_trunc('day', now()) group by 1, 2"
```

### Measuring search quality

Copy `evals/retrieval.example.json` to `evals/retrieval.json`, write real questions from
your members with the URL fragment each should find, and run `pnpm eval`. It reports how
often the right page comes first, with and without reranking.

### Backups

```sh
docker compose exec postgres pg_dump -U bot -d bot -Fc -f /tmp/bot.dump
docker compose cp postgres:/tmp/bot.dump ./bot.dump
```

Restore:

```sh
docker compose cp ./bot.dump postgres:/tmp/bot.dump
docker compose exec postgres pg_restore -U bot -d bot --clean --if-exists --no-owner /tmp/bot.dump
```

The knowledge base can be rebuilt from its sources; what only exists in the database is the
logs and the chosen settings. A dump contains the messages of the indexed channels, so
treat it as private.

## Customizing

- **Another language for the fixed texts:** add a locale to `src/i18n.ts` and to
  `BOT_LOCALE` in `src/config.ts`.
- **The bot's personality and rules:** `src/agent/prompt.ts`.
- **When it replies uninvited:** `src/agent/triage.ts`.
- **A different embedding model:** changing `EMBEDDING_MODEL` means regenerating every
  embedding, and `EMBEDDING_DIMENSIONS` in `src/db/schema.ts` has to match the model.

## Project layout

```
src/
  agent/     prompt, tools, the tool loop, triage, cost tracking
  bot/       Discord events, slash commands, actions, limits, owner notes
  discord/   history import and conversation grouping
  ingest/    crawler, GitHub reader, chunking, embeddings, storage
  search/    hybrid search and reranking
  worker/    scheduled jobs
  cli/       command-line tools
  db/        schema and migrations
drizzle/     SQL migrations
evals/       search evaluation questions
```

## License

[MIT](LICENSE)
