import 'dotenv/config';
import { App, HttpPlugin } from '@microsoft/teams.apps';
import { CapacityPlannerAgent } from './agent/service.js';

const port = Number(process.env.PORT ?? 3978);
const skipAuth = process.env.TEAMS_SKIP_AUTH === 'true';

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
