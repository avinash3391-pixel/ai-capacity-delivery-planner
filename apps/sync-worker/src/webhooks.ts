import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Outbox } from '@planner/data';

const MAX_BODY_BYTES = 1_048_576;

/** Jira Cloud signs webhook bodies with HMAC-SHA256 in X-Hub-Signature as "sha256=<hex>". */
export function verifyJiraSignature(secret: string, body: string, header: string | undefined): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'), 'utf8');
  const received = Buffer.from(header.slice('sha256='.length), 'utf8');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('payload too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface WebhookServerOptions {
  outbox: Outbox;
  teamId: string;
  jiraSecret?: string;
}

export function createWebhookServer(options: WebhookServerOptions): Server {
  return createServer(async (request, response) => {
    const reply = (status: number, body: Record<string, unknown>) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    try {
      if (request.method === 'GET' && request.url === '/healthz') return reply(200, { status: 'ok' });
      if (request.method !== 'POST' || request.url !== '/webhooks/jira') return reply(404, { error: 'not found' });
      if (!options.jiraSecret) return reply(503, { error: 'webhook secret not configured' });
      const body = await readBody(request);
      const signature = request.headers['x-hub-signature'];
      if (!verifyJiraSignature(options.jiraSecret, body, Array.isArray(signature) ? signature[0] : signature)) {
        return reply(401, { error: 'invalid signature' });
      }
      const event = JSON.parse(body) as { webhookEvent?: unknown; issue?: { key?: unknown } };
      await options.outbox.enqueue(options.teamId, 'source.changed', {
        source: 'JIRA',
        event: typeof event.webhookEvent === 'string' ? event.webhookEvent : 'unknown',
        issueKey: typeof event.issue?.key === 'string' ? event.issue.key : null
      });
      return reply(202, { accepted: true });
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === 'payload too large';
      return reply(tooLarge ? 413 : 400, { error: tooLarge ? 'payload too large' : 'invalid request' });
    }
  });
}
