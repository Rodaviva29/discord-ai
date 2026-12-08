import OpenAI from "openai";
import type { Conversation, Llm, LlmUsage, ToolResult, Turn } from "./types.ts";

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;

function usageOf(model: string, usage: OpenAI.CompletionUsage | undefined): LlmUsage {
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    model,
    // OpenAI reports cached tokens inside prompt_tokens; keep the two apart.
    inputTokens: Math.max(0, (usage?.prompt_tokens ?? 0) - cached),
    outputTokens: usage?.completion_tokens ?? 0,
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    // Left as null: the tool's own validation rejects it and the model is told.
    return null;
  }
}

/**
 * Chat model behind any OpenAI-compatible API (OpenAI, OpenRouter, Ollama, vLLM, ...).
 * Only the widely supported parts of the API are used: chat completions with function
 * tools, and JSON output.
 */
export function createOpenAiLlm(options: { apiKey?: string; baseUrl?: string }): Llm {
  const client = new OpenAI({
    // Local servers usually ignore the key, but the SDK insists on having one.
    apiKey: options.apiKey || "not-needed",
    baseURL: options.baseUrl,
  });

  return {
    provider: "openai",

    converse({ model, system, user, tools }): Conversation {
      const messages: Message[] = [
        { role: "system", content: system.join("\n\n") },
        { role: "user", content: user },
      ];
      const toolParams: OpenAI.Chat.Completions.ChatCompletionTool[] = tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          strict: tool.strict !== false,
        },
      }));
      let lastMessage: OpenAI.Chat.Completions.ChatCompletionMessage | null = null;

      return {
        async next({ allowTools }): Promise<Turn> {
          const response = await client.chat.completions.create({
            model,
            messages,
            ...(toolParams.length
              ? { tools: toolParams, tool_choice: allowTools ? "auto" : "none" }
              : {}),
          });
          const choice = response.choices[0];
          const usage = usageOf(response.model, response.usage);
          if (!choice) return { text: "", toolCalls: [], refused: false, usage };
          lastMessage = choice.message;
          if (choice.finish_reason === "content_filter" || choice.message.refusal) {
            return { text: "", toolCalls: [], refused: true, usage };
          }
          const toolCalls = (choice.message.tool_calls ?? [])
            .filter((call) => call.type === "function")
            .map((call) => ({
              id: call.id,
              name: call.function.name,
              input: parseArguments(call.function.arguments),
            }));
          return { text: (choice.message.content ?? "").trim(), toolCalls, refused: false, usage };
        },

        addToolResults(results: ToolResult[]) {
          if (lastMessage) {
            messages.push({
              role: "assistant",
              content: lastMessage.content,
              tool_calls: lastMessage.tool_calls,
            });
          }
          for (const result of results) {
            messages.push({ role: "tool", tool_call_id: result.id, content: result.content });
          }
        },
      };
    },

    async json({ model, system, user, schemaName, schema }) {
      const messages: Message[] = [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
      let response: OpenAI.Chat.Completions.ChatCompletion;
      try {
        response = await client.chat.completions.create({
          model,
          messages,
          response_format: {
            type: "json_schema",
            json_schema: { name: schemaName, schema, strict: true },
          },
        });
      } catch (err) {
        // Servers without schema-constrained output: fall back to plain JSON mode, with
        // the schema spelled out in the prompt.
        if (!(err instanceof OpenAI.BadRequestError)) throw err;
        response = await client.chat.completions.create({
          model,
          messages: [
            {
              role: "system",
              content: `${system}\n\nAnswer with a single JSON object matching this JSON Schema, and nothing else:\n${JSON.stringify(schema)}`,
            },
            { role: "user", content: user },
          ],
          response_format: { type: "json_object" },
        });
      }
      const usage = usageOf(response.model, response.usage);
      const text = response.choices[0]?.message.content ?? "";
      try {
        return { data: JSON.parse(text), usage };
      } catch {
        return { data: null, usage };
      }
    },
  };
}
