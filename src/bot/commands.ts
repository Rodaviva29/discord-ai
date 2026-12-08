import {
  type ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { isStyle } from "../agent/prompt.ts";
import type { Db } from "../db/client.ts";
import { actionLog } from "../db/schema.ts";
import type { Strings, StyleKey, SyncSource } from "../i18n.ts";
import { JOBS } from "../jobs.ts";
import { type PrivilegeConfig, resolvePrivileges } from "./privileges.ts";
import { saveSetting, saveStyle } from "./state.ts";

/** Settings the team changes through commands; stored in the database. */
export type BotSettings = {
  /** When off, the bot replies to nobody; it keeps recording history. */
  enabled: boolean;
  /** Replies and reactions without a mention, in the auto-reply channels. */
  auto: boolean;
  style: StyleKey;
};

const STYLE = "style";
const AI = "ai";

const SYNC_JOBS: Record<SyncSource, string> = {
  sites: JOBS.web,
  discord: JOBS.discordSync,
  github: JOBS.github,
};

export function buildCommands(t: Strings) {
  const c = t.commands;
  return [
    new SlashCommandBuilder()
      .setName(STYLE)
      .setDescription(c.styleDescription)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addStringOption((option) =>
        option
          .setName("mode")
          .setDescription(c.styleModeDescription)
          .setRequired(true)
          .addChoices(
            { name: t.styleLabels.serious, value: "serious" },
            { name: t.styleLabels.funny, value: "funny" },
            { name: t.styleLabels.silly, value: "silly" },
          ),
      ),
    new SlashCommandBuilder()
      .setName(AI)
      .setDescription(c.aiDescription)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((sub) => sub.setName("status").setDescription(c.statusDescription))
      .addSubcommand((sub) => sub.setName("on").setDescription(c.onDescription))
      .addSubcommand((sub) => sub.setName("off").setDescription(c.offDescription))
      .addSubcommand((sub) =>
        sub
          .setName("auto")
          .setDescription(c.autoDescription)
          .addBooleanOption((option) =>
            option.setName("enabled").setDescription(c.autoEnabledDescription).setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName("sync")
          .setDescription(c.syncDescription)
          .addStringOption((option) =>
            option
              .setName("source")
              .setDescription(c.syncSourceDescription)
              .setRequired(true)
              .addChoices(
                { name: c.syncChoices.sites, value: "sites" },
                { name: c.syncChoices.discord, value: "discord" },
                { name: c.syncChoices.github, value: "github" },
              ),
          ),
      ),
  ];
}

export type CommandContext = {
  db: Db;
  boss: PgBoss;
  settings: BotSettings;
  strings: Strings;
  privileges: PrivilegeConfig;
  dailyBudgetUsd: number | undefined;
};

async function statusText(ctx: CommandContext): Promise<string> {
  const rows = (
    await ctx.db.execute<{ kind: string; n: number }>(sql`
      SELECT source_type::text AS kind, count(*)::int AS n FROM documents GROUP BY 1
      UNION ALL SELECT 'pending', count(*)::int FROM discord_dirty
      UNION ALL SELECT 'messages', count(*)::int FROM discord_messages
    `)
  ).rows;
  const count = (kind: string) => rows.find((row) => row.kind === kind)?.n ?? 0;
  const [spend] = (
    await ctx.db.execute<{ usd: number; calls: number }>(sql`
      SELECT coalesce(sum(cost_usd), 0)::float8 AS usd,
             count(*) FILTER (WHERE purpose = 'agent')::int AS calls
      FROM usage_log WHERE created_at >= date_trunc('day', now())
    `)
  ).rows;
  return ctx.strings.commands.status({
    enabled: ctx.settings.enabled,
    auto: ctx.settings.auto,
    style: ctx.strings.styleLabels[ctx.settings.style],
    docs: count("docs"),
    website: count("website"),
    discord: count("discord"),
    github: count("github"),
    messages: count("messages"),
    pendingDays: count("pending"),
    spentUsd: spend?.usd ?? 0,
    agentCalls: spend?.calls ?? 0,
    budgetUsd: ctx.dailyBudgetUsd,
  });
}

/** Handles the bot's commands. Returns false if the interaction was not one of them. */
export async function handleCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<boolean> {
  if (interaction.commandName !== STYLE && interaction.commandName !== AI) return false;
  const c = ctx.strings.commands;
  const reply = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

  const roleIds = interaction.inCachedGuild() ? interaction.member.roles.cache.keys() : [];
  const allowed =
    resolvePrivileges(ctx.privileges, interaction.user.id, roleIds).can("commands") ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
  if (!allowed) {
    await reply(c.teamOnly);
    return true;
  }
  const log = (action: string, details: Record<string, unknown>) =>
    ctx.db.insert(actionLog).values({
      action,
      requestedBy: interaction.user.id,
      channelId: interaction.channelId,
      details,
    });

  if (interaction.commandName === STYLE) {
    const mode = interaction.options.getString("mode", true);
    if (!isStyle(mode)) {
      await reply(c.unknownOption);
      return true;
    }
    ctx.settings.style = mode;
    await saveStyle(ctx.db, mode);
    await log("set_style", { style: mode });
    await reply(c.styleChanged(ctx.strings.styleLabels[mode]));
    return true;
  }

  const sub = interaction.options.getSubcommand();
  if (sub === "status") {
    await reply(await statusText(ctx));
  } else if (sub === "on" || sub === "off") {
    ctx.settings.enabled = sub === "on";
    await saveSetting(ctx.db, "enabled", ctx.settings.enabled);
    await log("set_enabled", { enabled: ctx.settings.enabled });
    await reply(ctx.settings.enabled ? c.enabled : c.disabled);
  } else if (sub === "auto") {
    ctx.settings.auto = interaction.options.getBoolean("enabled", true);
    await saveSetting(ctx.db, "auto", ctx.settings.auto);
    await log("set_auto", { auto: ctx.settings.auto });
    await reply(c.autoChanged(ctx.settings.auto));
  } else if (sub === "sync") {
    const source = interaction.options.getString("source", true);
    if (!(source in SYNC_JOBS)) {
      await reply(c.unknownOption);
      return true;
    }
    const key = source as SyncSource;
    try {
      await ctx.boss.send(SYNC_JOBS[key], {});
      await log("sync", { source });
      await reply(c.syncRequested(c.syncChoices[key]));
    } catch {
      await reply(c.syncFailed);
    }
  }
  return true;
}
