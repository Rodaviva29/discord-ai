import {
  Client,
  Events,
  GatewayIntentBits,
  type Message,
  type PartialMessage,
  Partials,
} from "discord.js";
import { PgBoss } from "pg-boss";
import { runAgent } from "../agent/run.ts";
import { triageMessage } from "../agent/triage.ts";
import { communityProfile, loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { actionLog } from "../db/schema.ts";
import { strings } from "../i18n.ts";
import { createEmbedder } from "../ingest/embed.ts";
import { createLlm } from "../llm/index.ts";
import { logger } from "../logger.ts";
import { McpHub } from "../mcp/hub.ts";
import { actionsFor } from "./actions.ts";
import { callsByName, replyText } from "./addressing.ts";
import { type BotSettings, buildCommands, handleCommand } from "./commands.ts";
import { HistoryRecorder } from "./history.ts";
import { DailyBudget, SlidingWindow } from "./limits.ts";
import { OwnerNotes } from "./notes.ts";
import { type PrivilegeConfig, type Privileges, resolvePrivileges } from "./privileges.ts";
import { keepTyping, splitForDiscord } from "./reply.ts";
import {
  forgetReplies,
  getReplies,
  loadFlag,
  loadStyle,
  pruneReplies,
  saveReplies,
} from "./state.ts";

/** Earlier channel messages given to the agent as context. */
const CONTEXT_MESSAGES = 15;
/** Earlier messages given to the triage; fewer, to keep it cheap. */
const TRIAGE_CONTEXT_MESSAGES = 6;
/** Messages shorter than this never reach the triage. */
const MIN_TRIAGE_CHARS = 15;
/** After the bot answers someone, that person's next messages count as the same conversation. */
const FOLLOW_UP_MS = 3 * 60_000;

const config = loadConfig();
const t = strings(config.BOT_LOCALE);
const profile = communityProfile(config);
const { db, pool } = createDb(config.DATABASE_URL);
const llm = createLlm(config);
const agent = {
  db,
  embedder: createEmbedder(config),
  llm,
  model: config.AGENT_MODEL,
  profile,
};
const triage = { db, llm, model: config.TRIAGE_MODEL, profile };

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  // Needed to receive DMs and events for messages that are no longer cached.
  partials: [Partials.Channel, Partials.Message],
  // The bot never pings @everyone, roles or users, only the person it is replying to.
  allowedMentions: { parse: [], repliedUser: true },
});

const notes = new OwnerNotes(client, db, config.NOTES_CHANNEL_ID, config.OWNER_USER_ID);
const history = new HistoryRecorder(db, config.DISCORD_INDEX_CHANNELS);
const replyChannels = new Set(config.DISCORD_REPLY_CHANNELS);
const autoReplyChannels = new Set(config.DISCORD_AUTO_REPLY_CHANNELS);
/** Channel -> who the bot last talked to, and when. */
const lastExchange = new Map<string, { userId: string; at: number }>();

const privilegeConfig: PrivilegeConfig = {
  ownerId: config.OWNER_USER_ID,
  moderatorUserIds: config.MODERATOR_USER_IDS,
  moderatorRoleIds: config.MODERATOR_ROLE_IDS,
  moderatorPermissions: config.MODERATOR_PERMISSIONS,
};
const mcp = await McpHub.connect(config.MCP_SERVERS);

const settings: BotSettings = { enabled: true, auto: true, style: "funny" };
// Only used to ask the worker for jobs; the queue itself is managed by the worker.
const boss = new PgBoss({
  connectionString: config.DATABASE_URL,
  schedule: false,
  supervise: false,
  migrate: false,
});
boss.on("error", (err) => logger.error({ err }, "Job queue error"));
const budget = new DailyBudget(db, config.DAILY_BUDGET_USD);
/** Answers per user: 8 in 10 minutes. */
const userLimit = new SlidingWindow(8, 10 * 60_000);
/** Uninvited replies per channel: one every 30 seconds. */
const channelCooldown = new SlidingWindow(1, 30_000);
/** Uninvited reactions per channel: one per minute. */
const reactionCooldown = new SlidingWindow(1, 60_000);

/**
 * Checks whether the message is in a listed channel: the channel itself, its category, or,
 * for threads, the parent channel and that channel's category.
 */
function inChannelList(message: Message | PartialMessage, list: Set<string>): boolean {
  const channel = message.channel;
  if (list.has(channel.id)) return true;
  if (!("parentId" in channel) || !channel.parentId) return false;
  if (list.has(channel.parentId)) return true;
  const grandparentId = channel.isThread() ? channel.parent?.parentId : null;
  return Boolean(grandparentId && list.has(grandparentId));
}

/**
 * May the bot reply here? In DMs, when they are allowed (the owner always may); in the
 * guild, only in the allowed channels.
 */
function mayReplyIn(message: Message): boolean {
  if (!message.inGuild()) {
    return config.DISCORD_ALLOW_DMS || message.author.id === config.OWNER_USER_ID;
  }
  return replyChannels.size === 0 || inChannelList(message, replyChannels);
}

function displayName(message: Message): string {
  return message.member?.displayName ?? message.author.displayName ?? message.author.username;
}

/** The message text without the mention of the bot. */
function cleanContent(message: Message): string {
  const me = client.user?.id;
  const text = me ? message.content.replaceAll(new RegExp(`<@!?${me}>`, "g"), "") : message.content;
  return text.trim();
}

async function isAddressedToBot(message: Message): Promise<boolean> {
  const me = client.user;
  if (!me) return false;
  if (!message.inGuild()) return true; // DM
  if (message.mentions.users.has(me.id)) return true;
  // A reply to one of the bot's messages continues the conversation without a mention.
  if (message.reference?.messageId) {
    const referenced = await message.fetchReference().catch(() => null);
    return referenced?.author.id === me.id;
  }
  // Called by name, including the nickname it has in this guild.
  const names = [me.username, me.displayName, message.guild.members.me?.displayName ?? ""];
  if (callsByName(message.content, names)) return true;
  // Follow-up: the same person keeps talking right after the bot answered them.
  const last = lastExchange.get(message.channelId);
  const talkingToOthers = message.mentions.users.size > 0 || message.mentions.roles.size > 0;
  return (
    last !== undefined &&
    last.userId === message.author.id &&
    Date.now() - last.at < FOLLOW_UP_MS &&
    !talkingToOthers
  );
}

async function channelContext(message: Message, limit: number): Promise<string[]> {
  const before = await message.channel.messages
    .fetch({ limit, before: message.id })
    .catch(() => null);
  if (!before) return [];
  return [...before.values()]
    .filter((m) => m.content.trim())
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .map((m) => {
      // Every message carries its ID: the bot can correct its own, and pin any of them.
      const who = m.author.id === client.user?.id ? "you (bot)" : displayName(m);
      return `[${who}, id=${m.id}]: ${m.content}`;
    });
}

/** Messages without a mention: only the ones that might matter reach the triage. */
async function spontaneous(message: Message): Promise<{ reply: boolean; emoji: string | null }> {
  const silent = { reply: false, emoji: null };
  if (!settings.auto) return silent;
  if (!message.inGuild() || !inChannelList(message, autoReplyChannels)) return silent;
  const text = message.content.trim();
  if (text.length < MIN_TRIAGE_CHARS) return silent;
  // Replies and mentions of other people are conversation between members.
  if (message.reference || message.mentions.users.size || message.mentions.roles.size) {
    return silent;
  }
  if (await budget.exhausted()) return silent;

  const decided = await triageMessage(triage, {
    channelContext: await channelContext(message, TRIAGE_CONTEXT_MESSAGES),
    authorName: displayName(message),
    message: text,
  });
  // The per-channel cooldowns only count when the bot is actually going to act.
  return {
    reply: decided.reply && channelCooldown.allow(message.channelId),
    emoji: decided.emoji && reactionCooldown.allow(message.channelId) ? decided.emoji : null,
  };
}

/** What the author may ask for beyond a regular member, from the owner ID and their roles. */
async function privilegesOf(message: Message): Promise<Privileges> {
  // In a DM there is no member object: look the person up in the guild.
  const member =
    message.member ??
    (await client.guilds.cache
      .get(config.DISCORD_GUILD_ID)
      ?.members.fetch(message.author.id)
      .catch(() => null));
  return resolvePrivileges(privilegeConfig, message.author.id, member?.roles.cache.keys() ?? []);
}

async function answer(message: Message): Promise<void> {
  const privileges = await privilegesOf(message);
  if (privileges.role !== "owner" && !userLimit.allow(message.author.id)) {
    await message.react("⏳").catch(() => {});
    return;
  }

  const stopTyping = keepTyping(message);
  try {
    const authorName = displayName(message);
    const actions = actionsFor(
      client,
      db,
      config.OWNER_USER_ID,
      message,
      authorName,
      t,
      notes,
      config.DISCORD_ALLOW_DMS,
      privileges,
    );
    const extraTools = mcp.toolsFor(privileges.can("mcp"), (server, tool, input) =>
      db.insert(actionLog).values({
        action: "mcp_call",
        requestedBy: message.author.id,
        channelId: message.channelId,
        messageId: message.id,
        details: { server, tool, input: JSON.stringify(input ?? null).slice(0, 2000) },
      }),
    );
    const result = await runAgent(agent, {
      channelContext: await channelContext(message, CONTEXT_MESSAGES),
      authorName,
      message: cleanContent(message) || t.emptyMessage,
      messageId: message.id,
      role: privileges.role,
      extraTools,
      repliedToId: message.reference?.messageId,
      ownerNotes: notes.current,
      retractedNotes: notes.retracted,
      style: settings.style,
      actions,
    });
    // No useful text: if the bot acted (a reaction, say) or only leftovers remain, the
    // action is the answer; if it did nothing at all, say so.
    const text = result.refused ? t.refusal : replyText(result.text, actions.reacted());
    const fallback = result.toolCalls || result.text.trim() ? "" : t.emptyReply;
    const parts = splitForDiscord(text || fallback);
    lastExchange.set(message.channelId, { userId: message.author.id, at: Date.now() });

    // If the question was edited, correct the earlier answer instead of sending another.
    const previous = await getReplies(db, message.id);
    const sent: string[] = [];
    for (const [i, part] of parts.entries()) {
      const existingId = previous[i];
      const existing = existingId
        ? await message.channel.messages.fetch(existingId).catch(() => null)
        : null;
      const out = existing
        ? await existing.edit(part)
        : i === 0
          ? await message.reply(part)
          : "send" in message.channel
            ? await message.channel.send(part)
            : await message.reply(part);
      sent.push(out.id);
    }
    for (const leftover of previous.slice(parts.length)) {
      await message.channel.messages.delete(leftover).catch(() => {});
    }

    if (previous.length) {
      await db.insert(actionLog).values({
        action: "edit_own_reply",
        requestedBy: message.author.id,
        channelId: message.channelId,
        messageId: sent[0],
      });
    }
    await saveReplies(db, message.id, message.channelId, sent);
  } catch (err) {
    logger.error({ err, messageId: message.id }, "Failed to answer");
    await message.reply(t.errorReply).catch(() => {});
  } finally {
    stopTyping();
  }
}

client.once(Events.ClientReady, async (ready) => {
  const guild = ready.guilds.cache.get(config.DISCORD_GUILD_ID);
  if (!guild) {
    logger.error({ guildId: config.DISCORD_GUILD_ID }, "The bot is not in the configured guild");
    return;
  }
  logger.info(
    {
      bot: ready.user.tag,
      guild: guild.name,
      indexedChannels: config.DISCORD_INDEX_CHANNELS.length,
      autoReplyChannels: autoReplyChannels.size,
    },
    "Bot connected",
  );
  await notes.loadRetracted();
  await notes.reload();
  settings.style = await loadStyle(db);
  settings.enabled = await loadFlag(db, "enabled", true);
  settings.auto = await loadFlag(db, "auto", true);
  // "create" adds or updates just these commands; it leaves the bot's other commands alone.
  for (const command of buildCommands(t)) {
    await guild.commands
      .create(command)
      .catch((err) => logger.error({ err, command: command.name }, "Failed to register command"));
  }
  await boss.start().catch((err) => logger.error({ err }, "Job queue unavailable"));
  await pruneReplies(db).catch((err) => logger.warn({ err }, "Failed to prune old replies"));
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.guildId !== config.DISCORD_GUILD_ID) return;
  try {
    await handleCommand(interaction, {
      db,
      boss,
      settings,
      strings: t,
      privileges: privilegeConfig,
      dailyBudgetUsd: config.DAILY_BUDGET_USD,
    });
  } catch (err) {
    logger.error({ err, command: interaction.commandName }, "Command failed");
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.inGuild() && message.guildId !== config.DISCORD_GUILD_ID) return;
  if (message.author.bot) return;
  if (notes.isNotesChannel(message)) {
    await notes.reload();
    return;
  }
  await history.recordMessage(message);
  if (!settings.enabled || !mayReplyIn(message)) return;
  if (await isAddressedToBot(message)) {
    await answer(message);
    return;
  }
  const decided = await spontaneous(message);
  if (decided.emoji) await message.react(decided.emoji).catch(() => {});
  if (decided.reply) await answer(message);
});

client.on(Events.MessageUpdate, async (_old, updated) => {
  if (notes.isNotesChannel(updated)) {
    await notes.reload();
    return;
  }
  const message = updated.partial ? await updated.fetch().catch(() => null) : updated;
  if (!message || message.author.bot) return;
  if (message.inGuild() && message.guildId !== config.DISCORD_GUILD_ID) return;
  await history.recordMessage(message);
  // Only re-answer the edit of a question the bot already answered.
  if (settings.enabled && (await getReplies(db, message.id)).length) await answer(message);
});

client.on(Events.MessageDelete, async (message) => {
  if (notes.isNotesChannel(message)) {
    // Deleting a note withdraws it.
    await notes.reload({ afterDeletion: true });
    return;
  }
  await history.recordDeletion([message.id]);
  // If the question was deleted, the bot's answers to it no longer make sense.
  for (const replyId of await getReplies(db, message.id)) {
    await message.channel.messages.delete(replyId).catch(() => {});
  }
  await forgetReplies(db, message.id);
});

client.on(Events.MessageBulkDelete, async (messages) => {
  const first = messages.first();
  if (first && notes.isNotesChannel(first)) {
    await notes.reload({ afterDeletion: true });
    return;
  }
  await history.recordDeletion([...messages.keys()]);
});

client.on(Events.Error, (err) => logger.error({ err }, "Discord client error"));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    logger.info({ signal }, "Shutting down");
    await client.destroy();
    await mcp.close();
    await boss.stop().catch(() => {});
    await pool.end();
    process.exit(0);
  });
}

await client.login(config.DISCORD_TOKEN);
