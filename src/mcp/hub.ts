import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ExtraTools } from "../agent/tools.ts";
import type { LlmTool } from "../llm/types.ts";
import { logger } from "../logger.ts";

export type McpServerConfig = {
  /** Short name; it prefixes the server's tools as the model sees them. */
  name: string;
  /** Streamable HTTP endpoint of the server. */
  url: string;
  /** Sent as a Bearer token, when set. */
  token?: string;
  headers?: Record<string, string>;
  /** Tools any member's question may use. Keep these read-only. "*" means all. */
  publicTools: string[];
  /** Tools only the owner and moderators with the `mcp` permission may use. "*" means all. */
  teamTools: string[];
};

const MAX_RESULT_CHARS = 20_000;
const MAX_NAME_LENGTH = 64;

type Entry = {
  /** Name as offered to the model: `<server>__<tool>`. */
  exposedName: string;
  toolName: string;
  server: Server;
  tool: LlmTool;
  audience: "public" | "team";
};

type Server = { config: McpServerConfig; client: Client };

function matches(list: string[], toolName: string): boolean {
  return list.includes("*") || list.includes(toolName);
}

/** Tool names must be plain identifiers for every model provider. */
export function exposedToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, MAX_NAME_LENGTH);
}

/** Flattens an MCP tool result into text for the model. */
export function resultText(result: unknown): string {
  const content = (result as { content?: unknown })?.content;
  const parts = Array.isArray(content)
    ? content.map((item: { type?: string; text?: string }) =>
        item?.type === "text" && typeof item.text === "string" ? item.text : `[${item?.type}]`,
      )
    : [];
  const structured = (result as { structuredContent?: unknown })?.structuredContent;
  const text = parts.join("\n").trim() || (structured ? JSON.stringify(structured) : "(empty)");
  const body =
    text.length > MAX_RESULT_CHARS
      ? `${text.slice(0, MAX_RESULT_CHARS)}\n\n[result cut: ${text.length} characters in total]`
      : text;
  return (result as { isError?: boolean })?.isError ? `The tool reported an error: ${body}` : body;
}

async function open(config: McpServerConfig): Promise<Client> {
  const client = new Client({ name: "discord-ai-knowledge-bot", version: "1.0.0" });
  const headers = {
    ...config.headers,
    ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
  };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers } }),
  );
  return client;
}

/**
 * Connections to the configured MCP servers. Each server's tools are offered to the agent
 * under `<server>__<tool>`, split into the ones any member may trigger and the ones kept
 * for the team. A tool listed in neither is never offered.
 */
export class McpHub {
  private entries: Entry[] = [];

  /** Connects to every server. One that fails is logged and left out; the bot still starts. */
  static async connect(configs: McpServerConfig[]): Promise<McpHub> {
    const hub = new McpHub();
    for (const config of configs) {
      try {
        const server: Server = { config, client: await open(config) };
        const { tools } = await server.client.listTools();
        let offered = 0;
        for (const tool of tools) {
          const audience = matches(config.publicTools, tool.name)
            ? "public"
            : matches(config.teamTools, tool.name)
              ? "team"
              : null;
          if (!audience) continue;
          const exposedName = exposedToolName(config.name, tool.name);
          hub.entries.push({
            exposedName,
            toolName: tool.name,
            server,
            audience,
            tool: {
              name: exposedName,
              description: `[${config.name}] ${tool.description ?? tool.name}`,
              parameters: tool.inputSchema as Record<string, unknown>,
              // Third-party schemas rarely meet the strict-mode rules.
              strict: false,
            },
          });
          offered++;
        }
        logger.info(
          { server: config.name, available: tools.length, offered },
          "MCP server connected",
        );
      } catch (err) {
        logger.error({ err, server: config.name }, "Could not connect to MCP server");
      }
    }
    return hub;
  }

  /** Number of tools offered per server, for status output. */
  summary(): { server: string; publicTools: number; teamTools: number }[] {
    const servers = new Map<string, { server: string; publicTools: number; teamTools: number }>();
    for (const entry of this.entries) {
      const name = entry.server.config.name;
      const row = servers.get(name) ?? { server: name, publicTools: 0, teamTools: 0 };
      if (entry.audience === "public") row.publicTools++;
      else row.teamTools++;
      servers.set(name, row);
    }
    return [...servers.values()];
  }

  /**
   * The tools one conversation may use: the public ones, plus the team ones when the
   * person is allowed them. `onCall` is told about every call, for the action log.
   */
  toolsFor(
    includeTeamTools: boolean,
    onCall?: (server: string, tool: string, input: unknown) => Promise<unknown> | undefined,
  ): ExtraTools | undefined {
    const allowed = this.entries.filter((entry) => entry.audience === "public" || includeTeamTools);
    if (!allowed.length) return undefined;
    return {
      tools: allowed.map((entry) => entry.tool),
      call: async (name, input) => {
        const entry = allowed.find((candidate) => candidate.exposedName === name);
        if (!entry) throw new Error(`Unknown tool: ${name}`);
        await onCall?.(entry.server.config.name, entry.toolName, input);
        const request = {
          name: entry.toolName,
          arguments: (input ?? {}) as Record<string, unknown>,
        };
        try {
          return resultText(await entry.server.client.callTool(request));
        } catch (err) {
          // The session may have expired: reconnect once and try again.
          logger.warn({ err, server: entry.server.config.name }, "MCP call failed; reconnecting");
          entry.server.client = await open(entry.server.config);
          return resultText(await entry.server.client.callTool(request));
        }
      },
    };
  }

  async close(): Promise<void> {
    const clients = new Set(this.entries.map((entry) => entry.server.client));
    await Promise.all([...clients].map((client) => client.close().catch(() => {})));
  }
}
