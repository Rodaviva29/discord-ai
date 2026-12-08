import type { Config } from "../config.ts";
import { createAnthropicLlm } from "./anthropic.ts";
import { createOpenAiLlm } from "./openai.ts";
import type { Llm } from "./types.ts";

export type { Llm } from "./types.ts";

/** The chat model provider chosen in the configuration. */
export function createLlm(config: Config): Llm {
  if (config.LLM_PROVIDER === "openai") {
    return createOpenAiLlm({ apiKey: config.OPENAI_API_KEY, baseUrl: config.OPENAI_BASE_URL });
  }
  // The configuration schema guarantees the key is present for this provider.
  return createAnthropicLlm(config.ANTHROPIC_API_KEY ?? "");
}
