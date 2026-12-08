import type { StyleKey } from "../i18n.ts";
import type { Llm, ToolResult } from "../llm/types.ts";
import { logger } from "../logger.ts";
import { buildSystem, type Profile } from "./prompt.ts";
import {
  type AgentActions,
  type ExtraTools,
  runTool,
  type ToolContext,
  toolsFor,
} from "./tools.ts";
import { recordUsage } from "./usage.ts";

/** Tool rounds per answer; once exhausted, the model answers with what it has. */
const MAX_TOOL_ROUNDS = 5;

export type AgentDeps = Omit<ToolContext, "actions"> & {
  llm: Llm;
  model: string;
  profile: Profile;
};

export type AgentInput = {
  /** Earlier channel messages, oldest first, already formatted. */
  channelContext: string[];
  authorName: string;
  message: string;
  /** ID of the message being answered, and of the message it replies to, if any. */
  messageId?: string;
  repliedToId?: string;
  /** The author is on the team; the model is told, so it knows whose requests these are. */
  role?: "owner" | "moderator" | null;
  /** Tools from connected services that this conversation may use. */
  extraTools?: ExtraTools;
  ownerNotes: string[];
  /** Notes the owner deleted recently: things the agent must no longer state. */
  retractedNotes?: string[];
  style?: StyleKey;
  /** Actions available in this conversation; without them the agent only searches and answers. */
  actions?: AgentActions;
};

export type AgentResult = {
  text: string;
  toolCalls: number;
  /** The model declined to answer; the caller decides what to tell the person. */
  refused: boolean;
};

function attributes(input: AgentInput): string {
  const id = input.messageId ? ` id="${input.messageId}"` : "";
  const reply = input.repliedToId ? ` replying_to="${input.repliedToId}"` : "";
  const role = input.role ? ` role="${input.role}"` : "";
  return role + id + reply;
}

function userTurn(input: AgentInput): string {
  const today = new Date().toISOString().slice(0, 10);
  const history = input.channelContext.length
    ? `<previous_channel_messages>\n${input.channelContext.join("\n")}\n</previous_channel_messages>\n\n`
    : "";
  return `${history}Today's date: ${today}\n\n<message author="${input.authorName}"${attributes(input)}>\n${input.message}\n</message>\n\nReply to this message.`;
}

export async function runAgent(deps: AgentDeps, input: AgentInput): Promise<AgentResult> {
  const toolContext: ToolContext = {
    db: deps.db,
    embedder: deps.embedder,
    actions: input.actions,
    extra: input.extraTools,
  };
  const conversation = deps.llm.converse({
    model: deps.model,
    system: buildSystem(deps.profile, input.ownerNotes, input.style, input.retractedNotes),
    user: userTurn(input),
    tools: toolsFor(input.actions, input.extraTools),
  });
  let toolCalls = 0;

  for (let round = 0; ; round++) {
    const turn = await conversation.next({ allowTools: round < MAX_TOOL_ROUNDS });
    await recordUsage(deps.db, "agent", turn.usage);

    if (turn.refused) {
      logger.warn("The model declined to answer");
      return { text: "", toolCalls, refused: true };
    }
    if (!turn.toolCalls.length) return { text: turn.text, toolCalls, refused: false };

    const results = await Promise.all(
      turn.toolCalls.map(async (call): Promise<ToolResult> => {
        toolCalls++;
        try {
          return { id: call.id, content: await runTool(toolContext, call.name, call.input) };
        } catch (err) {
          logger.warn({ err, tool: call.name }, "Tool call failed");
          return {
            id: call.id,
            content: "The tool failed. Try another way or answer without it.",
            isError: true,
          };
        }
      }),
    );
    conversation.addToolResults(results);
  }
}
