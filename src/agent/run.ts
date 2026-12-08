import type Anthropic from "@anthropic-ai/sdk";
import type { StyleKey } from "../i18n.ts";
import { logger } from "../logger.ts";
import { buildSystem, type Profile } from "./prompt.ts";
import { type AgentActions, runTool, type ToolContext, toolsFor } from "./tools.ts";
import { recordUsage } from "./usage.ts";

/** Tool rounds per answer; once exhausted, the model answers with what it has. */
const MAX_TOOL_ROUNDS = 5;
const MAX_TOKENS = 8000;

export type AgentDeps = Omit<ToolContext, "actions"> & {
  anthropic: Anthropic;
  model: string;
  profile: Profile;
};

export type AgentInput = {
  /** Earlier channel messages, oldest first, already formatted. */
  channelContext: string[];
  authorName: string;
  message: string;
  ownerNotes: string[];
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

function userTurn(input: AgentInput): string {
  const today = new Date().toISOString().slice(0, 10);
  const history = input.channelContext.length
    ? `<previous_channel_messages>\n${input.channelContext.join("\n")}\n</previous_channel_messages>\n\n`
    : "";
  return `${history}Today's date: ${today}\n\n<message author="${input.authorName}">\n${input.message}\n</message>\n\nReply to this message.`;
}

export async function runAgent(deps: AgentDeps, input: AgentInput): Promise<AgentResult> {
  const system = buildSystem(deps.profile, input.ownerNotes, input.style);
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: userTurn(input) }];
  const tools = toolsFor(input.actions);
  const toolContext: ToolContext = { db: deps.db, embedder: deps.embedder, actions: input.actions };
  let toolCalls = 0;

  for (let round = 0; ; round++) {
    const allowTools = round < MAX_TOOL_ROUNDS;
    const response = await deps.anthropic.beta.messages.create({
      model: deps.model,
      max_tokens: MAX_TOKENS,
      system,
      messages,
      tools,
      tool_choice: { type: allowTools ? "auto" : "none" },
      // Chat conversation: low effort is enough and keeps answers fast.
      output_config: { effort: "low" },
      // If the model declines on a safety false positive, the API retries on another model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    await recordUsage(deps.db, "agent", response.model, response.usage);

    if (response.stop_reason === "refusal") {
      logger.warn({ details: response.stop_details }, "The model declined to answer");
      return { text: "", toolCalls, refused: true };
    }

    const toolUses = response.content.filter((block) => block.type === "tool_use");
    if (response.stop_reason !== "tool_use" || !toolUses.length) {
      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("")
        .trim();
      return { text, toolCalls, refused: false };
    }

    messages.push({ role: "assistant", content: response.content });
    const results = await Promise.all(
      toolUses.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        toolCalls++;
        try {
          const content = await runTool(toolContext, call.name, call.input);
          return { type: "tool_result", tool_use_id: call.id, content };
        } catch (err) {
          logger.warn({ err, tool: call.name }, "Tool call failed");
          return {
            type: "tool_result",
            tool_use_id: call.id,
            content: "The tool failed. Try another way or answer without it.",
            is_error: true,
          };
        }
      }),
    );
    messages.push({ role: "user", content: results });
  }
}
