import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { toolsFor } from "../agent/tools.ts";
import { exposedToolName, McpHub, resultText } from "./hub.ts";

/** A real MCP server over HTTP, stateless, with a read tool, a write tool and an unlisted one. */
const seenAuth: (string | undefined)[] = [];
const deleted: string[] = [];
let server: Server;
let url: string;

function buildMcpServer(): McpServer {
  const mcp = new McpServer({ name: "test-wiki", version: "1.0.0" });
  mcp.registerTool(
    "search_pages",
    { description: "Searches the wiki.", inputSchema: { query: z.string() } },
    async ({ query }) => ({ content: [{ type: "text", text: `Found: page about ${query}` }] }),
  );
  mcp.registerTool(
    "delete_page",
    { description: "Deletes a page.", inputSchema: { path: z.string() } },
    async ({ path }) => {
      deleted.push(path);
      return { content: [{ type: "text", text: `Deleted ${path}` }] };
    },
  );
  mcp.registerTool(
    "update_settings",
    { description: "Changes settings.", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: "changed" }] }),
  );
  return mcp;
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    seenAuth.push(req.headers.authorization);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => transport.close());
    await buildMcpServer().connect(transport);
    await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const config = () => ({
  name: "wiki",
  url,
  token: "secret-token",
  publicTools: ["search_pages"],
  teamTools: ["delete_page"],
});

test("tools are split between everyone and the team, and unlisted ones are never offered", async () => {
  const hub = await McpHub.connect([config()]);
  try {
    expect(hub.summary()).toEqual([{ server: "wiki", publicTools: 1, teamTools: 1 }]);

    const member = hub.toolsFor(false);
    expect(member?.tools.map((tool) => tool.name)).toEqual(["wiki__search_pages"]);
    expect(member?.tools[0]?.strict).toBe(false);
    expect(member?.tools[0]?.description).toBe("[wiki] Searches the wiki.");

    const team = hub.toolsFor(true);
    expect(team?.tools.map((tool) => tool.name)).toEqual([
      "wiki__search_pages",
      "wiki__delete_page",
    ]);

    // They reach the model after the bot's own tools.
    expect(toolsFor(undefined, member).map((tool) => tool.name)).toEqual([
      "search",
      "open_document",
      "wiki__search_pages",
    ]);
    expect(seenAuth.every((header) => header === "Bearer secret-token")).toBe(true);
  } finally {
    await hub.close();
  }
});

test("calls go through, are reported for logging, and stay within what was offered", async () => {
  const hub = await McpHub.connect([config()]);
  try {
    const logged: string[] = [];
    const log = async (srv: string, tool: string, input: unknown) => {
      logged.push(`${srv}/${tool} ${JSON.stringify(input)}`);
    };

    const member = hub.toolsFor(false, log);
    expect(await member?.call("wiki__search_pages", { query: "raids" })).toBe(
      "Found: page about raids",
    );
    // A member's conversation cannot reach a team tool, even by naming it.
    await expect(member?.call("wiki__delete_page", { path: "/x" })).rejects.toThrow("Unknown tool");
    expect(deleted).toEqual([]);

    const team = hub.toolsFor(true, log);
    expect(await team?.call("wiki__delete_page", { path: "/old" })).toBe("Deleted /old");
    expect(deleted).toEqual(["/old"]);
    expect(logged).toEqual([
      'wiki/search_pages {"query":"raids"}',
      'wiki/delete_page {"path":"/old"}',
    ]);
  } finally {
    await hub.close();
  }
});

test("a server that cannot be reached is skipped", async () => {
  const hub = await McpHub.connect([{ ...config(), url: "http://127.0.0.1:1/mcp" }]);
  expect(hub.summary()).toEqual([]);
  expect(hub.toolsFor(true)).toBeUndefined();
});

test("tool names and results are made safe for the model", () => {
  expect(exposedToolName("wiki", "read.page/v2")).toBe("wiki__read_page_v2");
  expect(exposedToolName("wiki", "x".repeat(100))).toHaveLength(64);
  expect(resultText({ content: [{ type: "text", text: "a" }, { type: "image" }] })).toBe(
    "a\n[image]",
  );
  expect(resultText({ content: [{ type: "text", text: "nope" }], isError: true })).toBe(
    "The tool reported an error: nope",
  );
  expect(resultText({ content: [], structuredContent: { ok: true } })).toBe('{"ok":true}');
});
