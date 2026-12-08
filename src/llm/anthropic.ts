import Anthropic from "@anthropic-ai/sdk";
import type { Conversation, Llm, LlmUsage, ToolResult, Turn } from "./types.ts";

const MAX_TOKENS = 8000;

type AnthropicUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

function usageOf(model: string, usage: AnthropicUsage): LlmUsage {
  return {
    model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

/** System blocks with the cache breakpoint on the last one: the prompt rarely changes. */
function systemBlocks(system: string[]): Anthropic.Beta.BetaTextBlockParam[] {
  return system.map((text, i) => ({
    type: "text",
    text,
    ...(i === system.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));
}

export function createAnthropicLlm(apiKey: string): Llm {
  const client = new Anthropic({ apiKey });

  return {
    provider: "anthropic",

    converse({ model, system, user, tools }): Conversation {
      const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: user }];
      const toolParams: Anthropic.Beta.BetaTool[] = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        ...(tool.strict === false ? {} : { strict: true }),
        input_schema: tool.parameters as Anthropic.Beta.BetaTool["input_schema"],
      }));
      let lastContent: Anthropic.Beta.BetaContentBlock[] = [];

      return {
        async next({ allowTools }): Promise<Turn> {
          const response = await client.beta.messages.create({
            model,
            max_tokens: MAX_TOKENS,
            system: systemBlocks(system),
            messages,
            tools: toolParams,
            tool_choice: { type: allowTools ? "auto" : "none" },
            // Chat conversation: low effort is enough and keeps answers fast.
            output_config: { effort: "low" },
            // If the model declines on a safety false positive, the API retries on another model.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          });
          lastContent = response.content;
          const usage = usageOf(response.model, response.usage);
          if (response.stop_reason === "refusal") {
            return { text: "", toolCalls: [], refused: true, usage };
          }
          const toolCalls =
            response.stop_reason === "tool_use"
              ? response.content
                  .filter((block) => block.type === "tool_use")
                  .map((block) => ({ id: block.id, name: block.name, input: block.input }))
              : [];
          const text = response.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("")
            .trim();
          return { text, toolCalls, refused: false, usage };
        },

        addToolResults(results: ToolResult[]) {
          // The assistant turn goes back unchanged, thinking blocks included.
          messages.push({ role: "assistant", content: lastContent });
          messages.push({
            role: "user",
            content: results.map((result) => ({
              type: "tool_result" as const,
              tool_use_id: result.id,
              content: result.content,
              ...(result.isError ? { is_error: true } : {}),
            })),
          });
        },
      };
    },

    async json({ model, system, user, schema }) {
      const response = await client.messages.create({
        model,
        max_tokens: 1000,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: user }],
        output_config: { effort: "low", format: { type: "json_schema", schema } },
      });
      const usage = usageOf(response.model, response.usage);
      if (response.stop_reason !== "end_turn") return { data: null, usage };
      const text = response.content.find((block) => block.type === "text")?.text ?? "";
      try {
        return { data: JSON.parse(text), usage };
      } catch {
        return { data: null, usage };
      }
    },
  };
}
