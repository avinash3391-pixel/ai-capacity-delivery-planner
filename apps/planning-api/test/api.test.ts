import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { createMemoryDataPlatform, type DataPlatform } from '@planner/data';
import { CapacityPlannerAgent, createPlanningTools } from '@planner/intelligence';
import { AuthError, developmentAuthenticator, type Authenticator } from '@planner/intelligence';
import { planToCsv } from '../src/exports.js';
import { buildServer } from '../src/server.js';
import { buildDeliveryPlan } from '@planner/planning';
import { mockPlanningDataset } from '@planner/fixtures';

function server(
  authenticate: Authenticator = developmentAuthenticator('phoenix'),
  platform: DataPlatform = createMemoryDataPlatform()
) {
  const datasets = new MockPlanningDatasetProvider();
  return buildServer({
    datasets,
    registry: createPlanningTools(),
    agent: new CapacityPlannerAgent(datasets, undefined, { models: null }),
    platform,
    epicId: 'PDS-117632',
    authenticate,
    allowedOrigins: ['https://dashboard.example.com']
  }).app;
}
const as = (roles: string, user = 'u1') => ({ 'x-dev-user': user, 'x-dev-roles': roles });

describe('planning API', () => {
  it('requires authentication and serves health and OpenAPI without it', async () => {
    const app = server(async () => {
      throw new AuthError('A bearer token is required.');
    });
    expect((await app.inject({ url: '/v1/health' })).statusCode).toBe(200);
    const unauthorized = await app.inject({ url: '/v1/teams/phoenix/capacity' });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers['www-authenticate']).toBe('Bearer');
    const spec = (await app.inject({ url: '/openapi.json' })).json<{
      openapi: string;
      paths: Record<string, unknown>;
    }>();
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/v1/teams/{teamId}/assessment', '/v1/assistant/messages'])
    );
  });

  it('returns the validated assessment with an ETag and honours If-None-Match', async () => {
    const app = server();
    const first = await app.inject({
      url: '/v1/teams/phoenix/assessment?targetDate=2026-12-17',
      headers: as('MANAGER')
    });
    expect(first.statusCode).toBe(200);
    expect(first.json<{ verdict: string }>().verdict).toBe('AT_RISK');
    const etag = String(first.headers.etag);
    const second = await app.inject({
      url: '/v1/teams/phoenix/assessment?targetDate=2026-12-17',
      headers: { ...as('MANAGER'), 'if-none-match': etag }
    });
    expect(second.statusCode).toBe(304);
  });

  it('enforces roles, team access and input validation', async () => {
    const app = server();
    expect((await app.inject({ url: '/v1/teams/phoenix/recommendations', headers: as('VIEWER') })).statusCode).toBe(
      403
    );
    expect((await app.inject({ url: '/v1/teams/phoenix/audit', headers: as('TEAM_LEAD') })).statusCode).toBe(403);
    expect((await app.inject({ url: '/v1/teams/other/capacity', headers: as('ADMIN') })).statusCode).toBe(404);
    expect(
      (await app.inject({ url: '/v1/teams/phoenix/assessment?targetDate=not-a-date', headers: as('MANAGER') }))
        .statusCode
    ).toBe(400);
  });

  it('paginates work items with an opaque cursor', async () => {
    const app = server();
    const page = (await app.inject({ url: '/v1/teams/phoenix/work-items?limit=3', headers: as('VIEWER') })).json<{
      items: unknown[];
      nextCursor: string;
    }>();
    expect(page.items).toHaveLength(3);
    const next = (
      await app.inject({ url: `/v1/teams/phoenix/work-items?limit=3&cursor=${page.nextCursor}`, headers: as('VIEWER') })
    ).json<{ items: { id: string }[] }>();
    expect(next.items[0]?.id).not.toBe((page.items[0] as { id: string }).id);
  });

  it('replays idempotent scenario requests and keeps assistant threads per user', async () => {
    const app = server();
    const request = {
      method: 'POST' as const,
      url: '/v1/teams/phoenix/scenarios',
      headers: { ...as('MANAGER'), 'idempotency-key': 'scenario-key-1' },
      payload: { operations: [{ kind: 'DEFER_WORK', workItemId: 'TASK-3' }] }
    };
    const first = await app.inject(request);
    const replay = await app.inject(request);
    expect(first.json<{ scenario: { completionDate: string } }>().scenario.completionDate).toBe('2026-12-17');
    expect(replay.headers['idempotent-replayed']).toBe('true');

    const ask = await app.inject({
      method: 'POST',
      url: '/v1/assistant/messages',
      headers: as('MANAGER', 'alice'),
      payload: { message: 'Can we deliver by December 17?' }
    });
    const { threadId } = ask.json<{ threadId: string }>();
    const followUp = await app.inject({
      method: 'POST',
      url: '/v1/assistant/messages',
      headers: as('MANAGER', 'alice'),
      payload: { message: 'and December 24?', threadId }
    });
    expect(followUp.json<{ routedBy: string }>().routedBy).toBe('FOLLOW_UP');
    const otherUser = await app.inject({
      method: 'POST',
      url: '/v1/assistant/messages',
      headers: as('MANAGER', 'mallory'),
      payload: { message: 'and December 24?', threadId }
    });
    expect(otherUser.json<{ routedBy: string }>().routedBy).not.toBe('FOLLOW_UP');
  });

  it('exports CSV and PowerPoint, neutralising spreadsheet formulas', async () => {
    const app = server();
    const csv = await app.inject({ url: '/v1/teams/phoenix/exports/plan.csv', headers: as('MANAGER') });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\r\n')[0]).toContain('work_item_id');
    const pptx = await app.inject({ url: '/v1/teams/phoenix/exports/plan.pptx', headers: as('MANAGER') });
    expect(pptx.statusCode).toBe(200);
    expect(pptx.rawPayload.subarray(0, 2).toString()).toBe('PK');

    const dataset = structuredClone(mockPlanningDataset);
    const plan = buildDeliveryPlan(dataset, 'PDS-117632', { includeRecommendations: false });
    if (plan.schedule?.items[0]) plan.schedule.items[0].employeeName = '=HYPERLINK("http://evil")';
    expect(planToCsv(plan)).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('sends CORS headers only to allowed origins', async () => {
    const app = server();
    const allowed = await app.inject({ url: '/v1/health', headers: { origin: 'https://dashboard.example.com' } });
    const denied = await app.inject({ url: '/v1/health', headers: { origin: 'https://evil.example.com' } });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://dashboard.example.com');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('reports forecast calibration and assistant feedback for the learning loop', async () => {
    const platform = createMemoryDataPlatform();
    await platform.learning.recordPrediction({
      teamId: 'phoenix',
      epicId: 'PDS-117632',
      inputHash: 'h1',
      engineVersion: '2.1.0',
      asOfDate: '2026-11-01',
      predictedCompletion: '2026-12-01',
      p85: '2026-12-05'
    });
    await platform.learning.recordOutcome({ teamId: 'phoenix', epicId: 'PDS-117632', completedDate: '2026-12-04' });
    await platform.audit.append({
      teamId: 'phoenix',
      actor: 'u1',
      action: 'assistant.feedback',
      subject: 'DELIVERY_PLAN',
      details: { rating: -1 }
    });
    const app = server(undefined, platform);

    const calibration = await app.inject({ url: '/v1/teams/phoenix/calibration', headers: as('VIEWER') });
    expect(calibration.json()).toMatchObject({
      report: { status: 'INSUFFICIENT_HISTORY', predictions: 1, biasDays: 3, p85Coverage: 1 }
    });
    expect((await app.inject({ url: '/v1/teams/phoenix/feedback', headers: as('VIEWER') })).statusCode).toBe(403);
    const feedback = await app.inject({ url: '/v1/teams/phoenix/feedback?days=7', headers: as('MANAGER') });
    expect(feedback.json()).toEqual({ positive: 0, negative: 1, negativeByIntent: { DELIVERY_PLAN: 1 } });
  });
});
