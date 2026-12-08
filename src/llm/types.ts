/**
 * Provider-neutral interface to a chat model. The agent and the triage are written against
 * this, so the same code runs on Anthropic or on any OpenAI-compatible API.
 */
export type JsonSchema = Record<string, unknown>;

export type LlmTool = {
  name: string;
  description: string;
  /** JSON Schema of the tool's arguments: an object with every property required. */
  parameters: JsonSchema;
  /**
   * Whether the provider should enforce the schema exactly. On by default; turned off for
   * third-party schemas (MCP tools), which rarely meet the strict-mode rules.
   */
  strict?: boolean;
};

export type ToolCall = { id: string; name: string; input: unknown };

export type ToolResult = { id: string; content: string; isError?: boolean };

export type LlmUsage = {
  /** Model that actually served the request, as reported by the provider. */
  model: string;
  /** Input tokens billed at the normal rate (cached tokens are counted separately). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type Turn = {
  text: string;
  toolCalls: ToolCall[];
  /** The provider declined to answer on policy grounds. */
  refused: boolean;
  usage: LlmUsage;
};

/** One exchange with tools: ask for a turn, hand back tool results, ask again. */
export interface Conversation {
  next(options: { allowTools: boolean }): Promise<Turn>;
  addToolResults(results: ToolResult[]): void;
}

export interface Llm {
  readonly provider: "anthropic" | "openai";

  converse(options: {
    model: string;
    /** System prompt blocks, most stable first; providers that cache do so up to the last one. */
    system: string[];
    user: string;
    tools: LlmTool[];
  }): Conversation;

  /** One-shot request for an object matching `schema`. `data` is null if none came back. */
  json(options: {
    model: string;
    system: string;
    user: string;
    schemaName: string;
    schema: JsonSchema;
  }): Promise<{ data: unknown; usage: LlmUsage | null }>;
}
