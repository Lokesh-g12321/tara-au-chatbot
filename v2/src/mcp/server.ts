// MCP server (stdio): exposes Tara's tools (AU website search, official rate tables, calculators, branch finder) to any
// MCP client: AI assistants, internal agent platforms, IDEs. Same tool code and schemas as the chat agent.
//   node src/mcp/server.ts          (configure the client to run this command)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TOOLS, loadToolData, runTool } from '../agent/tools.ts';
import { loadIndex } from '../retrieval/hybrid.ts';

process.env.LOG_LEVEL ??= 'warn'; // stdout carries the protocol: keep logs quiet
await loadIndex();
await loadToolData();

const server = new McpServer({ name: 'tara-au-bank', version: '2.0.0' });
for (const t of TOOLS) {
  const shape = (t.schema as any).shape;
  server.registerTool(t.name, { description: t.description, inputSchema: shape }, async (args: unknown) => {
    const sources: { title: string; url: string }[] = [];
    const r = await runTool(t.name, JSON.stringify(args), { addSource: (h) => (sources.push({ title: h.title, url: h.url }), sources.length) });
    return { content: [{ type: 'text' as const, text: JSON.stringify(r.result, null, 2) }], isError: !r.ok };
  });
}
await server.connect(new StdioServerTransport());
