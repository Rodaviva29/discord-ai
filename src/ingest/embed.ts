import OpenAI from "openai";
import { VoyageAIClient } from "voyageai";
import type { Config } from "../config.ts";

const BATCH_MAX_TEXTS = 64;
/** About 8 thousand tokens: fits the per-minute limit of Voyage accounts with no payment method. */
const BATCH_MAX_CHARS = 24_000;
const RATE_LIMIT_RETRIES = 8;
const RATE_LIMIT_WAIT_MS = 25_000;

/** Both SDKs put the HTTP status on the error, under different names. */
function isRateLimit(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const status = "statusCode" in err ? err.statusCode : "status" in err ? err.status : undefined;
  return status === 429;
}

function toBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const text of texts) {
    if (
      current.length >= BATCH_MAX_TEXTS ||
      (current.length && chars + text.length > BATCH_MAX_CHARS)
    ) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(text);
    chars += text.length;
  }
  if (current.length) batches.push(current);
  return batches;
}

export type Embedder = {
  documents(
    texts: string[],
    onWait?: (seconds: number) => void,
  ): Promise<{ embeddings: number[][]; tokens: number }>;
  query(text: string): Promise<number[]>;
  /** Scores each text's relevance to the query (0 to 1), in the order they were given. */
  rerank?: (query: string, texts: string[]) => Promise<number[]>;
};

type EmbedFn = (
  input: string[],
  kind: "document" | "query",
) => Promise<{ embeddings: number[][]; tokens: number }>;

export type EmbedderConfig = Pick<
  Config,
  | "EMBEDDING_PROVIDER"
  | "EMBEDDING_MODEL"
  | "EMBEDDING_DIMENSIONS"
  | "EMBEDDING_API_KEY"
  | "EMBEDDING_BASE_URL"
  | "OPENAI_API_KEY"
  | "OPENAI_BASE_URL"
  | "VOYAGE_API_KEY"
  | "RERANK_MODEL"
>;

function voyageEmbed(client: VoyageAIClient, model: string, dimensions: number): EmbedFn {
  return async (input, kind) => {
    const response = await client.embed({
      input,
      model,
      inputType: kind,
      outputDimension: dimensions,
    });
    const rows = [...(response.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return {
      embeddings: rows.map((row) => row.embedding ?? []),
      tokens: response.usage?.totalTokens ?? 0,
    };
  };
}

/** Embeddings from any OpenAI-compatible `/embeddings` endpoint. */
function openAiEmbed(client: OpenAI, model: string): EmbedFn {
  return async (input) => {
    const response = await client.embeddings.create({ model, input, encoding_format: "float" });
    const rows = [...response.data].sort((a, b) => a.index - b.index);
    return {
      embeddings: rows.map((row) => row.embedding),
      tokens: response.usage?.total_tokens ?? 0,
    };
  };
}

export function createEmbedder(config: EmbedderConfig): Embedder {
  const dimensions = config.EMBEDDING_DIMENSIONS;
  const voyage = config.VOYAGE_API_KEY
    ? new VoyageAIClient({ apiKey: config.VOYAGE_API_KEY })
    : undefined;

  let rawEmbed: EmbedFn;
  if (config.EMBEDDING_PROVIDER === "openai") {
    const client = new OpenAI({
      // Local servers usually ignore the key, but the SDK insists on having one.
      apiKey: config.EMBEDDING_API_KEY ?? config.OPENAI_API_KEY ?? "not-needed",
      baseURL: config.EMBEDDING_BASE_URL ?? config.OPENAI_BASE_URL,
    });
    rawEmbed = openAiEmbed(client, config.EMBEDDING_MODEL);
  } else {
    if (!voyage) throw new Error("VOYAGE_API_KEY is required when EMBEDDING_PROVIDER is voyage");
    rawEmbed = voyageEmbed(voyage, config.EMBEDDING_MODEL, dimensions);
  }

  const embed: EmbedFn = async (input, kind) => {
    const result = await rawEmbed(input, kind);
    if (result.embeddings.length !== input.length) {
      throw new Error("The embedding provider returned a different number of vectors than asked");
    }
    const wrong = result.embeddings.find((vector) => vector.length !== dimensions);
    if (wrong) {
      throw new Error(
        `${config.EMBEDDING_MODEL} returned vectors of ${wrong.length} dimensions, but EMBEDDING_DIMENSIONS is ${dimensions}. Set EMBEDDING_DIMENSIONS=${wrong.length} and restart.`,
      );
    }
    return result;
  };

  const rerankModel = config.RERANK_MODEL;

  return {
    async documents(texts, onWait) {
      const embeddings: number[][] = [];
      let tokens = 0;
      for (const batch of toBatches(texts)) {
        for (let attempt = 0; ; attempt++) {
          try {
            const result = await embed(batch, "document");
            embeddings.push(...result.embeddings);
            tokens += result.tokens;
            break;
          } catch (err) {
            if (!isRateLimit(err) || attempt >= RATE_LIMIT_RETRIES) throw err;
            onWait?.(RATE_LIMIT_WAIT_MS / 1000);
            await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_WAIT_MS));
          }
        }
      }
      return { embeddings, tokens };
    },
    async query(text) {
      const { embeddings } = await embed([text], "query");
      return embeddings[0] as number[];
    },
    // Reranking has no OpenAI-compatible standard, so it is available only through Voyage,
    // whichever provider generates the embeddings.
    rerank:
      voyage && rerankModel
        ? async (query, texts) => {
            const response = await voyage.rerank({ query, documents: texts, model: rerankModel });
            const scores = new Array<number>(texts.length).fill(0);
            for (const item of response.data ?? []) {
              if (item.index !== undefined) scores[item.index] = item.relevanceScore ?? 0;
            }
            return scores;
          }
        : undefined,
  };
}
