import '@planner/platform/load-env';
import { App, HttpPlugin } from '@microsoft/teams.apps';
import { CapacityPlannerAgent } from '@planner/intelligence';
import { loadConfig } from '@planner/platform';

const config = loadConfig();
const port = config.port;
const skipAuth = config.teamsSkipAuth;

const http = new HttpPlugin(undefined, { dangerouslyAllowUnauthenticatedRequests: skipAuth });
const app = new App({ dangerouslyAllowUnauthenticatedRequests: skipAuth, plugins: [http] });
const planner = new CapacityPlannerAgent();

http.get('/', (_request: unknown, response: { status(code: number): { json(body: object): void } }) => {
  response.status(200).json({
    service: 'AI Capacity & Delivery Planner',
    status: 'running',
    messagingEndpoint: '/api/messages'
  });
});

app.on('message', async ({ send, activity }) => {
  await send({ type: 'typing' });
  const text = activity.text?.trim() ?? '';
  const response = await planner.respond(text);
  await send(response);
});

app.start(port).catch((error) => {
  console.error('Failed to start AI Capacity & Delivery Planner:', error);
  process.exitCode = 1;
});
