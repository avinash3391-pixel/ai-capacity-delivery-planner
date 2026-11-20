import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { spotlight } from './guardrails.js';

export const mcpServerSchema = z.object({
  name: z.string().min(1),
  url: z.url(),
  allowedTools: z.array(z.string().min(1)).min(1),
  headers: z.record(z.string(), z.string()).optional()
});
export type McpServerConfig = z.infer<typeof mcpServerSchema>;

export interface ExternalContext {
  server: string;
  tool: string;
  text: string;
  authoritative: false;
}

const MAX_CONTEXT_CHARS = 4000;

/**
 * Client for allowlisted external MCP servers. Their output is supplementary, never a source for planning numbers,
 * and is returned spotlighted as untrusted data.
 */
export class ExternalContextClient {
  constructor(
    private readonly servers: McpServerConfig[],
    private readonly connect: (server: McpServerConfig) => Promise<Pick<Client, 'callTool' | 'close'>> = async (
      server
    ) => {
      const client = new Client({ name: 'capacity-planner', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } })
      );
      return client;
    }
  ) {}

  async fetch(serverName: string, tool: string, args: Record<string, unknown>): Promise<ExternalContext> {
    const server = this.servers.find((entry) => entry.name === serverName);
    if (!server) throw new Error(`MCP server ${serverName} is not allowlisted.`);
    if (!server.allowedTools.includes(tool)) throw new Error(`Tool ${tool} is not allowlisted on ${serverName}.`);
    const client = await this.connect(server);
    try {
      const result = (await client.callTool({ name: tool, arguments: args })) as {
        content?: { type: string; text?: string }[];
      };
      const text = (result.content ?? [])
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
        .slice(0, MAX_CONTEXT_CHARS);
      return { server: serverName, tool, text: spotlight(text), authoritative: false };
    } finally {
      await client.close();
    }
  }
}
