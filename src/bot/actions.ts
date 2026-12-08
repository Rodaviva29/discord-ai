import { type Client, DiscordAPIError, type Message, RESTJSONErrorCodes } from "discord.js";
import type { AgentActions } from "../agent/tools.ts";
import type { Db } from "../db/client.ts";
import { actionLog } from "../db/schema.ts";
import type { Strings } from "../i18n.ts";
import { actionsToday } from "./limits.ts";
import type { OwnerNotes } from "./notes.ts";
import type { Privileges } from "./privileges.ts";

const OWNER_NOTES_PER_DAY = 3;
const SELF_DMS_PER_DAY = 5;
const REACTED =
  "Reaction added. If the message asked for nothing else, finish now without writing any text.";

function dmsClosed(err: unknown): boolean {
  return (
    err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser
  );
}

function missingPermissions(err: unknown): boolean {
  return err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.MissingPermissions;
}

function pinLimitReached(err: unknown): boolean {
  return (
    err instanceof DiscordAPIError &&
    err.code === RESTJSONErrorCodes.MaximumNumberOfPinsReachedForTheChannel
  );
}

/**
 * Actions the agent can trigger while answering `message`. The recipients are fixed here
 * (the owner and the message author); the model only chooses the text. Team actions
 * (pinning, polls, notes) exist only when the author's privileges grant them. The strings
 * returned go back to the model, so they are in English whatever the bot's locale.
 */
export function actionsFor(
  client: Client,
  db: Db,
  ownerId: string,
  message: Message,
  authorName: string,
  t: Strings,
  notes: OwnerNotes,
  allowDms: boolean,
  privileges: Privileges,
): AgentActions & { reacted(): boolean } {
  const log = (action: string, details: Record<string, unknown>) =>
    db.insert(actionLog).values({
      action,
      requestedBy: message.author.id,
      channelId: message.channelId,
      messageId: message.id,
      details,
    });

  let reacted = false;
  // Notes need both the permission and a channel to keep them in.
  const mayAddNotes = privileges.can("notes") && notes.enabled;

  return {
    pinMessage: privileges.can("pin")
      ? async (messageId, pin, channelId) => {
          // A message link can point at another channel, but only within this guild.
          const channel =
            channelId && channelId !== message.channelId
              ? await message.guild?.channels.fetch(channelId).catch(() => null)
              : message.channel;
          if (!channel?.isTextBased()) return "There is no such channel in this server.";
          const target = await channel.messages.fetch(messageId).catch(() => null);
          if (!target) return "There is no message with that ID in that channel.";
          if (target.pinned === pin) {
            return pin ? "That message is already pinned." : "That message is not pinned.";
          }
          try {
            await (pin ? target.pin() : target.unpin());
          } catch (err) {
            if (missingPermissions(err)) {
              return "Could not do it: the bot lacks the permission to pin messages in that channel.";
            }
            if (pinLimitReached(err)) {
              return "Could not pin: that channel has reached its limit of pinned messages.";
            }
            throw err;
          }
          await log(pin ? "pin_message" : "unpin_message", {
            targetMessageId: messageId,
            targetChannelId: channel.id,
          });
          return pin ? "Message pinned." : "Message unpinned.";
        }
      : undefined,

    createPoll: privileges.can("poll")
      ? async (poll) => {
          if (!message.channel.isSendable()) return "The bot cannot write in this channel.";
          try {
            await message.channel.send({
              poll: {
                question: { text: poll.question },
                answers: poll.options.map((text) => ({ text })),
                duration: poll.durationHours,
                allowMultiselect: poll.allowMultiple,
              },
            });
          } catch (err) {
            if (missingPermissions(err)) {
              return "Could not create the poll: the bot lacks the permission to create polls in this channel.";
            }
            throw err;
          }
          await log("create_poll", { question: poll.question, options: poll.options });
          return "Poll created in the channel. Do not repeat its question or options in your reply.";
        }
      : undefined,

    saveNote: mayAddNotes
      ? async (text) => {
          try {
            await notes.add(text);
          } catch {
            return "Could not save the note: the bot cannot write in the notes channel.";
          }
          await log("save_note", { text });
          return "Note saved. It is now part of your notes.";
        }
      : undefined,

    reacted: () => reacted,

    async sendOwnerNote(text) {
      if ((await actionsToday(db, message.author.id, "owner_note")) >= OWNER_NOTES_PER_DAY) {
        return `Limit reached: this person already sent ${OWNER_NOTES_PER_DAY} notes in the last 24 hours. The note was not delivered.`;
      }
      const owner = await client.users.fetch(ownerId);
      const header = t.ownerNote(
        authorName,
        message.author.id,
        message.inGuild() ? message.channelId : null,
      );
      const quoted = text.slice(0, 1600).replaceAll("\n", "\n> ");
      await owner.send(`${header}\n> ${quoted}\n${message.url}`);
      await log("owner_note", { text });
      return "Note delivered to the owner.";
    },

    sendSelfDm: !allowDms
      ? undefined
      : async (text) => {
          if (!message.inGuild())
            return "This conversation is already a private message; reply here.";
          if ((await actionsToday(db, message.author.id, "self_dm")) >= SELF_DMS_PER_DAY) {
            return `Limit reached: this person already received ${SELF_DMS_PER_DAY} DMs in the last 24 hours. The DM was not sent.`;
          }
          try {
            await message.author.send(text);
          } catch (err) {
            if (dmsClosed(err)) {
              return "Could not send: the person has private messages closed for this server.";
            }
            throw err;
          }
          await log("self_dm", { text });
          return "DM sent.";
        },

    async react(emoji) {
      // One reaction per message; repeated requests are ignored without an error.
      if (!reacted) {
        reacted = true;
        try {
          await message.react(emoji);
        } catch {
          return "Could not react with that emoji.";
        }
      }
      return REACTED;
    },

    async editOwnMessage(messageId, text) {
      const target = await message.channel.messages.fetch(messageId).catch(() => null);
      if (!target || target.author.id !== client.user?.id) {
        return "There is no message of yours with that ID in this channel.";
      }
      await target.edit(text);
      await log("edit_own_message", { editedMessageId: messageId });
      return "Message corrected.";
    },
  };
}
