import '@planner/platform/load-env';
import { createServer } from 'node:http';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createPlanningDatasetProvider } from '@planner/connectors';
import {
  AuthError,
  createPlanningTools,
  defaultEpicId,
  developmentAuthenticator,
  entraAuthenticator,
  LOCAL_PRINCIPAL
} from '@planner/intelligence';
import { loadConfig } from '@planner/platform';
import { createPlannerMcpServer } from './server.js';

const config = loadConfig();
const registry = createPlanningTools();
const datasets = createPlanningDatasetProvider();
const epicId = defaultEpicId(config);
const defaultTeamId = config.planning.teamId ?? 'phoenix';

if (process.argv.includes('--http')) {
  const authenticate =
    config.api.authMode === 'entra' && config.api.entra
      ? entraAuthenticator({ ...config.api.entra, defaultTeamId })
      : developmentAuthenticator(defaultTeamId);
  // Stateless Streamable HTTP: a server per request, bound to the caller's principal (deploy behind APIM).
  createServer(async (request, response) => {
    if (request.url === '/healthz')
      return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    if (request.url !== '/mcp') return void response.writeHead(404).end();
    try {
      const principal = await authenticate(request.headers);
      const server = createPlannerMcpServer({ registry, datasets, epicId, principal });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      response.on('close', () => void transport.close().then(() => server.close()));
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      const status = error instanceof AuthError ? 401 : 500;
      if (!response.headersSent)
        response.writeHead(status, {
          'content-type': 'application/json',
          ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {})
        });
      response.end(JSON.stringify({ error: status === 401 ? 'unauthorized' : 'internal_error' }));
    }
  }).listen(config.api.mcpPort, () =>
    console.error(`capacity-planner MCP listening on http://0.0.0.0:${config.api.mcpPort}/mcp`)
  );
} else {
  // Local stdio clients run as the developer on this machine.
  const server = createPlannerMcpServer({ registry, datasets, epicId, principal: LOCAL_PRINCIPAL });
  await server.connect(new StdioServerTransport());
}
