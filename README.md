<div align="center">

<img src="docs/banner.webp" alt="Discord Companion" width="720">

# Discord Companion

**A Discord assistant that answers your community from your own docs, websites,<br>
chat history and GitHub, and stays on topic while doing it.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-22%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Postgres + pgvector](https://img.shields.io/badge/Postgres-pgvector-4169E1?logo=postgresql&logoColor=white)
![Docker Compose](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED?logo=docker&logoColor=white)
![Anthropic or OpenAI-compatible](https://img.shields.io/badge/models-Anthropic%20%7C%20OpenAI--compatible-8A2BE2)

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
| ⚡ **Acts** | Passes notes to the owner by DM, DMs the person who asked, reacts with emojis, fixes or deletes its own answers when the question is edited or deleted, and pins messages or creates polls when the owner asks. |
| 📝 **Owner's notes** | Whatever the owner writes in a notes channel becomes a standing instruction, applied immediately. The owner can also just tell the bot to remember something: it saves the note there and corrects its earlier answer. Deleting a note withdraws it: the bot stops stating it, even if it is still in the chat history. |
| 🧑‍🤝‍🧑 **A team, not just an owner** | Moderators, by role or by user, get exactly the abilities you list: pinning, polls, saving notes, slash commands, MCP tools. |
| 🔗 **MCP servers** | Connect any MCP server over HTTP and the bot can use its tools, with read-only ones open to everyone and the rest kept for the team. |
| 🎭 **Three voices** | Serious, funny or silly, switched with a slash command. |
| 🔌 **Your choice of models** | Anthropic by default, or any OpenAI-compatible API (OpenAI, OpenRouter, Ollama, vLLM, ...) for chat and for embeddings. |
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

Default models: Claude Sonnet 5.5 for the agent, Claude Haiku 5.5 for the triage, Voyage for
embeddings and reranking. Each can be swapped for another provider, see
[Model providers](#model-providers).

## Quick start

You need Docker and a Discord bot token. With the default providers you also need an
[Anthropic](https://console.anthropic.com) API key and a
[Voyage AI](https://www.voyageai.com) API key; to use others, see
[Model providers](#model-providers).

1. **Create the Discord bot.** In the
   [developer portal](https://discord.com/developers/applications), create an application,
   add a bot, enable the **Message Content Intent**, and invite it to your server with
   permission to view channels, send messages, add reactions and read message history
   (plus *Pin Messages* and *Create Polls* if you want the owner to be able to ask it for
   those).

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
| `NOTES_CHANNEL_ID` | Channel with the owner's notes for the AI. Only messages from the owner count, plus the notes the bot posts there at the owner's request, so the bot needs permission to read and send in it. Keep it private to the team. |
| `DISCORD_INDEX_CHANNELS` | Channels whose history enters the knowledge base. |
| `DISCORD_REPLY_CHANNELS` | Channels and categories where the bot may reply. Empty allows all; a category includes the channels inside it. |
| `DISCORD_ALLOW_DMS` | `true` by default. With `false` the bot ignores members' direct messages and no longer offers to DM them; the owner can still DM it and still receives notes. |
| `DISCORD_AUTO_REPLY_CHANNELS` | Channels and categories where the bot replies or reacts without being mentioned. They must also be allowed by the previous list. |

> [!WARNING]
> Only index public channels. Anything in `DISCORD_INDEX_CHANNELS` can show up in an answer
> to any member.

### Team and permissions

The owner can ask the bot for everything. Moderators can ask for what you grant them.

| Variable | What it is for |
|---|---|
| `MODERATOR_ROLE_IDS` | Discord roles whose members are moderators. |
| `MODERATOR_USER_IDS` | Individual moderators, by user ID. |
| `MODERATOR_PERMISSIONS` | What moderators may ask for, comma-separated. Default: `pin,poll`. |

| Permission | Lets a moderator |
|---|---|
| `pin` | Ask the bot to pin and unpin messages. |
| `poll` | Ask the bot to create polls. |
| `notes` | Tell the bot to remember something: it posts the note in the notes channel, where it becomes a standing instruction for everyone's conversations. Grant with care. |
| `commands` | Use `/ai` and `/style`. Members with *Manage Server* can always use them. |
| `mcp` | Use the team tools of connected MCP servers. |

Regular members can do none of these. The tools simply are not offered to the model in
their conversations, so there is nothing to talk it into.

### MCP servers

`MCP_SERVERS` is a JSON array of servers reachable over Streamable HTTP:

```sh
MCP_SERVERS='[{"name":"wiki","url":"https://wiki.example.com/api/mcp","token":"...","public_tools":["search_pages","read_page"],"team_tools":["write_page","create_page"]}]'
```

| Field | What it is for |
|---|---|
| `name` | Short name; the model sees the tools as `wiki__search_pages`. |
| `url` | The server's endpoint. |
| `token` | Sent as a Bearer token. Use `headers` instead for other schemes. |
| `public_tools` | Tools any member's question may use. |
| `team_tools` | Tools only the owner and moderators with the `mcp` permission may use. |

Tool lists are explicit: a tool in neither list is never offered, and `"*"` means all of
the server's tools. A server that is unreachable at startup is logged and skipped.

> [!WARNING]
> Anyone on Discord can talk to the bot, so `public_tools` should be read-only tools over
> content that is already public. Keep anything that creates, edits, deletes or publishes
> in `team_tools`, and prefer a token that can only do what you list. Every MCP call is
> recorded in `action_log`.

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

### Model providers

Chat models and embeddings are configured separately, so you can mix them (for example,
chat through OpenRouter with embeddings from Voyage).

| Variable | Default | What it is for |
|---|---|---|
| `LLM_PROVIDER` | `anthropic` | `anthropic`, or `openai` for any OpenAI-compatible API. |
| `ANTHROPIC_API_KEY` | | Required with `anthropic`. |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | | Used with `openai`. Leave the base URL empty for OpenAI itself; set it for OpenRouter, Ollama, vLLM and the like. Servers that need no key can omit it. |
| `AGENT_MODEL` | `claude-sonnet-5-5` | Writes the answers and decides which tools to use. Required with `openai`. |
| `TRIAGE_MODEL` | `claude-haiku-5-5` | Decides whether to reply uninvited. Required with `openai`. |
| `EMBEDDING_PROVIDER` | `voyage` | `voyage`, or `openai` for any OpenAI-compatible embeddings endpoint. |
| `VOYAGE_API_KEY` | | Required with `voyage`; also enables reranking with any embedding provider. |
| `EMBEDDING_API_KEY`, `EMBEDDING_BASE_URL` | the `OPENAI_` ones | For OpenAI-compatible embeddings served somewhere other than the chat model. |
| `EMBEDDING_MODEL` | `voyage-4` | Turns content and questions into vectors. Required with `openai`. |
| `EMBEDDING_DIMENSIONS` | `1024` | Vector size the embedding model produces (up to 2000). |
| `RERANK_MODEL` | `rerank-3` | Voyage model that reorders search results. `off` turns it off. |
| `DAILY_BUDGET_USD` | none | Once the day's estimated spend reaches it, the bot only answers when addressed. |

A minimal OpenAI-compatible setup:

```sh
LLM_PROVIDER=openai
OPENAI_API_KEY=sk-...
OPENAI_BASE_URL=https://openrouter.ai/api/v1   # omit for OpenAI itself
AGENT_MODEL=your-strong-model
TRIAGE_MODEL=your-fast-model

EMBEDDING_PROVIDER=openai
EMBEDDING_BASE_URL=https://api.openai.com/v1   # if different from the chat endpoint
EMBEDDING_API_KEY=sk-...
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIMENSIONS=1536
```

What to expect off the default path:

- **The model needs solid tool calling.** The agent searches and acts through tools; small
  local models often get this wrong.
- **Prompts were tuned on Claude.** Finer behaviors (staying on topic, staying quiet after a
  reaction, the triage) should be re-checked with `pnpm ask` and in a test channel.
- **Costs are only estimated for the default Claude models.** For others, tokens are
  recorded without a dollar figure and `DAILY_BUDGET_USD` does not count them.
- **Reranking exists only through Voyage.** Without `VOYAGE_API_KEY`, search uses the hybrid
  ranking alone.
- **Anthropic-only extras** (prompt caching, automatic retry on a false-positive refusal)
  do not apply to other providers.

> [!NOTE]
> Changing the embedding provider, model or dimensions rebuilds the knowledge base on the
> next start: vectors from different models cannot be compared. The worker re-crawls the
> sites and re-indexes the stored Discord history by itself.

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
- **Team abilities are gated in code.** Pinning, polls, notes and team MCP tools are only
  offered to the model when the author's ID or roles grant them.
- **Per user:** 8 answers in 10 minutes, 3 owner notes and 5 DMs per day.
- **Uninvited replies:** at most one every 30 seconds per channel.
- **Everything is logged.** Actions go to `action_log`; tokens and the estimated cost of
  each call to a known model go to `usage_log`. Embedding costs are not estimated.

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
- **Another model provider:** implement the `Llm` interface in `src/llm/types.ts`.

## Project layout

```
src/
  agent/     prompt, tools, the tool loop, triage, cost tracking
  llm/       provider-neutral chat interface: Anthropic and OpenAI-compatible
  bot/       Discord events, slash commands, actions, privileges, limits, owner notes
  mcp/       connections to MCP servers and per-audience tool lists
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
