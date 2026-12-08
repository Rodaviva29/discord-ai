import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createEmbedder } from "../ingest/embed.ts";
import { createOpenAiLlm } from "./openai.ts";

/**
 * A minimal OpenAI-compatible server: it records every request and answers from a queue
 * of canned responses, so the adapter is exercised over real HTTP.
 */
type Canned = { status?: number; body: unknown };
const requests: { path: string; body: Record<string, unknown> }[] = [];
const queue: Canned[] = [];
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      requests.push({ path: req.url ?? "", body: JSON.parse(raw || "{}") });
      const next = queue.shift() ?? { status: 500, body: { error: { message: "no response" } } };
      res.writeHead(next.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(next.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

function completion(message: Record<string, unknown>, finish = "stop") {
  return {
    body: {
      id: "c1",
      object: "chat.completion",
      model: "served-model",
      choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", ...message } }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 60 },
      },
    },
  };
}

const tool = {
  name: "search",
  description: "Searches.",
  parameters: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
    additionalProperties: false,
  },
};

test("a conversation with a tool call maps to and from the OpenAI wire format", async () => {
  requests.length = 0;
  queue.push(
    completion(
      {
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "search", arguments: '{"query":"x"}' },
          },
        ],
      },
      "tool_calls",
    ),
    completion({ content: " The answer. " }),
  );
  const llm = createOpenAiLlm({ baseUrl });
  const conversation = llm.converse({
    model: "my-model",
    system: ["Block one.", "Block two."],
    user: "Hello",
    tools: [tool],
  });

  const first = await conversation.next({ allowTools: true });
  expect(first.toolCalls).toEqual([{ id: "call_1", name: "search", input: { query: "x" } }]);
  expect(first.usage).toEqual({
    model: "served-model",
    inputTokens: 40,
    outputTokens: 20,
    cacheReadTokens: 60,
    cacheWriteTokens: 0,
  });

  conversation.addToolResults([{ id: "call_1", content: "result text" }]);
  const second = await conversation.next({ allowTools: false });
  expect(second.text).toBe("The answer.");
  expect(second.toolCalls).toEqual([]);

  const [one, two] = requests;
  expect(one?.path).toBe("/v1/chat/completions");
  expect(one?.body.model).toBe("my-model");
  expect(one?.body.tool_choice).toBe("auto");
  expect(one?.body.messages).toEqual([
    { role: "system", content: "Block one.\n\nBlock two." },
    { role: "user", content: "Hello" },
  ]);
  expect(one?.body.tools).toEqual([{ type: "function", function: { ...tool, strict: true } }]);
  expect(two?.body.tool_choice).toBe("none");
  expect(((two?.body.messages ?? []) as unknown[]).slice(2)).toEqual([
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "search", arguments: '{"query":"x"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "result text" },
  ]);
});

test("malformed tool arguments reach the tool as null instead of throwing", async () => {
  queue.push(
    completion(
      {
        content: null,
        tool_calls: [
          { id: "c", type: "function", function: { name: "search", arguments: "{oops" } },
        ],
      },
      "tool_calls",
    ),
  );
  const turn = await createOpenAiLlm({ baseUrl })
    .converse({ model: "m", system: ["s"], user: "u", tools: [tool] })
    .next({ allowTools: true });
  expect(turn.toolCalls).toEqual([{ id: "c", name: "search", input: null }]);
});

test("a content filter stop is reported as a refusal", async () => {
  queue.push(completion({ content: "" }, "content_filter"));
  const turn = await createOpenAiLlm({ baseUrl })
    .converse({ model: "m", system: ["s"], user: "u", tools: [] })
    .next({ allowTools: true });
  expect(turn.refused).toBe(true);
});

test("json output uses a schema, and falls back to JSON mode when the server rejects it", async () => {
  const schema = { type: "object", properties: { reply: { type: "boolean" } } };
  const llm = createOpenAiLlm({ baseUrl });

  requests.length = 0;
  queue.push(completion({ content: '{"reply":true}' }));
  const direct = await llm.json({ model: "m", system: "s", user: "u", schemaName: "v", schema });
  expect(direct.data).toEqual({ reply: true });
  expect(requests[0]?.body.response_format).toEqual({
    type: "json_schema",
    json_schema: { name: "v", schema, strict: true },
  });

  requests.length = 0;
  queue.push(
    { status: 400, body: { error: { message: "response_format json_schema not supported" } } },
    completion({ content: '{"reply":false}' }),
  );
  const fallback = await llm.json({ model: "m", system: "s", user: "u", schemaName: "v", schema });
  expect(fallback.data).toEqual({ reply: false });
  expect(requests).toHaveLength(2);
  expect(requests[1]?.body.response_format).toEqual({ type: "json_object" });

  queue.push(completion({ content: "not json" }));
  const broken = await llm.json({ model: "m", system: "s", user: "u", schemaName: "v", schema });
  expect(broken.data).toBeNull();
});

const embedderConfig = {
  EMBEDDING_PROVIDER: "openai" as const,
  EMBEDDING_MODEL: "embed-model",
  EMBEDDING_DIMENSIONS: 3,
  EMBEDDING_API_KEY: undefined,
  OPENAI_API_KEY: undefined,
  OPENAI_BASE_URL: undefined,
  VOYAGE_API_KEY: undefined,
  RERANK_MODEL: "rerank-3",
};

test("OpenAI-compatible embeddings keep input order and have no reranker", async () => {
  requests.length = 0;
  queue.push({
    body: {
      object: "list",
      model: "embed-model",
      data: [
        { object: "embedding", index: 1, embedding: [0, 1, 0] },
        { object: "embedding", index: 0, embedding: [1, 0, 0] },
      ],
      usage: { prompt_tokens: 7, total_tokens: 7 },
    },
  });
  const embedder = createEmbedder({ ...embedderConfig, EMBEDDING_BASE_URL: baseUrl });
  const result = await embedder.documents(["a", "b"]);
  expect(result).toEqual({
    embeddings: [
      [1, 0, 0],
      [0, 1, 0],
    ],
    tokens: 7,
  });
  expect(requests[0]?.path).toBe("/v1/embeddings");
  expect(requests[0]?.body).toMatchObject({ model: "embed-model", input: ["a", "b"] });
  expect(embedder.rerank).toBeUndefined();
});

test("a vector of the wrong size says which EMBEDDING_DIMENSIONS to set", async () => {
  queue.push({
    body: {
      object: "list",
      model: "embed-model",
      data: [{ object: "embedding", index: 0, embedding: [1, 0, 0, 0, 0] }],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    },
  });
  const embedder = createEmbedder({ ...embedderConfig, EMBEDDING_BASE_URL: baseUrl });
  await expect(embedder.query("a")).rejects.toThrow("Set EMBEDDING_DIMENSIONS=5");
});
