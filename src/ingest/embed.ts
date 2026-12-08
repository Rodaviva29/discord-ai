import { VoyageAIClient } from "voyageai";
import { EMBEDDING_DIMENSIONS } from "../db/schema.ts";

const BATCH_MAX_TEXTS = 64;
/** About 8 thousand tokens: fits the per-minute limit of Voyage accounts with no payment method. */
const BATCH_MAX_CHARS = 24_000;
const RATE_LIMIT_RETRIES = 8;
const RATE_LIMIT_WAIT_MS = 25_000;

function isRateLimit(err: unknown): boolean {
  return typeof err === "object" && err !== null && "statusCode" in err && err.statusCode === 429;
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

export function createEmbedder(apiKey: string, model: string, rerankModel?: string): Embedder {
  const client = new VoyageAIClient({ apiKey });

  async function embed(input: string[], inputType: "document" | "query") {
    const response = await client.embed({
      input,
      model,
      inputType,
      outputDimension: EMBEDDING_DIMENSIONS,
    });
    const rows = [...(response.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const embeddings = rows.map((row) => row.embedding ?? []);
    if (embeddings.length !== input.length || embeddings.some((e) => e.length === 0)) {
      throw new Error("Voyage returned a different number of embeddings than requested");
    }
    return { embeddings, tokens: response.usage?.totalTokens ?? 0 };
  }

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
    rerank: rerankModel
      ? async (query, texts) => {
          const response = await client.rerank({ query, documents: texts, model: rerankModel });
          const scores = new Array<number>(texts.length).fill(0);
          for (const item of response.data ?? []) {
            if (item.index !== undefined) scores[item.index] = item.relevanceScore ?? 0;
          }
          return scores;
        }
      : undefined,
  };
}
