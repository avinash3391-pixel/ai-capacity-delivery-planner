import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import {
  createMemoryDataPlatform,
  ManagerEditService,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider,
  type DataPlatform
} from '@planner/data';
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
  const datasets = new ManagerPlanningDatasetProvider(
    new ManagerLeaveDatasetProvider(
      new ManagerRosterDatasetProvider(new MockPlanningDatasetProvider(), platform.managerMembership),
      platform.managerLeaves
    ),
    platform.managerPlanning
  );
  const managerEdits = new ManagerEditService(datasets, platform);
  return buildServer({
    datasets,
    registry: createPlanningTools(),
    agent: new CapacityPlannerAgent(datasets, undefined, { models: null, managerEdits }),
    platform,
    epicId: 'PDS-117632',
    authenticate,
    managerEdits,
    jiraBaseUrl: 'https://jira.example.com',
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

  it('allows managers to create, update and revoke audited leave overrides', async () => {
    const platform = createMemoryDataPlatform();
    const app = server(undefined, platform);
    const created = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/leave',
      headers: as('MANAGER'),
      payload: {
        employeeId: 'resource-b',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
        reason: 'Reported verbally to manager'
      }
    });
    expect(created.statusCode).toBe(200);
    const leave = created.json<{ id: string }>();
    expect(
      (
        await app.inject({
          url: '/v1/teams/phoenix/manager-overrides/leave',
          headers: as('MANAGER')
        })
      ).json()
    ).toEqual([expect.objectContaining({ id: leave.id, revision: 1 })]);

    const updated = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/leave',
      headers: as('MANAGER'),
      payload: {
        id: leave.id,
        employeeId: 'resource-b',
        startDate: '2026-12-01',
        endDate: '2026-12-04',
        reason: 'Corrected manager input'
      }
    });
    expect(updated.json()).toMatchObject({ id: leave.id, revision: 2, endDate: '2026-12-04' });

    const revoked = await app.inject({
      method: 'POST',
      url: `/v1/teams/phoenix/manager-overrides/leave/${leave.id}/revoke`,
      headers: as('MANAGER')
    });
    expect(revoked.json()).toMatchObject({ id: leave.id, active: false, revision: 3 });
    const audit = await platform.audit.recent('phoenix', 10);
    expect(audit.map((event) => event.action)).toEqual([
      'manager_leave.revoked',
      'manager_leave.updated',
      'manager_leave.created'
    ]);
  });

  it('applies and reverts manager planning dates in subsequent assessments', async () => {
    const platform = createMemoryDataPlatform();
    const app = server(undefined, platform);
    const saved = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/planning',
      headers: as('MANAGER'),
      payload: {
        planningStartDate: '2026-11-23',
        planningEndDate: '2026-12-11',
        targetWorkItemId: 'PDS-117632',
        targetDate: '2026-12-18',
        reason: 'Development dates supplied by manager'
      }
    });
    expect(saved.statusCode).toBe(200);
    const assessment = await app.inject({
      url: '/v1/teams/phoenix/assessment',
      headers: as('MANAGER')
    });
    expect(assessment.json()).toMatchObject({
      evidence: {
        dates: {
          configuredTargetDate: '2026-12-18',
          planningWindow: { startDate: '2026-11-23', endDate: '2026-12-11' }
        }
      }
    });
    const reverted = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/planning/revoke',
      headers: as('MANAGER')
    });
    expect(reverted.json()).toMatchObject({ active: false });
  });

  it('allows managers to remove and restore members from the planning roster', async () => {
    const platform = createMemoryDataPlatform();
    const app = server(undefined, platform);
    const excluded = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/membership',
      headers: as('MANAGER'),
      payload: {
        employeeId: 'resource-b',
        action: 'EXCLUDE',
        reason: 'Temporarily assigned to another initiative'
      }
    });
    const override = excluded.json<{ id: string }>();
    const members = await app.inject({ url: '/v1/teams/phoenix/members', headers: as('MANAGER') });
    expect(members.json<{ id: string; inPlanningTeam: boolean }[]>()).toContainEqual(
      expect.objectContaining({ id: 'resource-b', inPlanningTeam: false })
    );

    await app.inject({
      method: 'POST',
      url: `/v1/teams/phoenix/manager-overrides/membership/${override.id}/revoke`,
      headers: as('MANAGER')
    });
    const restored = await app.inject({ url: '/v1/teams/phoenix/members', headers: as('MANAGER') });
    expect(restored.json<{ id: string; inPlanningTeam: boolean }[]>()).toContainEqual(
      expect.objectContaining({ id: 'resource-b', inPlanningTeam: true })
    );
    expect(restored.json()).toContainEqual(
      expect.objectContaining({ id: 'resource-e', sourceTeamId: 'atlas', isCrossTeam: true, inPlanningTeam: false })
    );
    const included = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/membership',
      headers: as('MANAGER'),
      payload: {
        employeeId: 'resource-e',
        action: 'INCLUDE',
        reason: 'Temporary mobile delivery support'
      }
    });
    expect(included.statusCode).toBe(200);
    const withCrossTeamMember = await app.inject({
      url: '/v1/teams/phoenix/capacity',
      headers: as('MANAGER')
    });
    expect(withCrossTeamMember.json<{ team: { people: { employeeId: string }[] } }>().team.people).toContainEqual(
      expect.objectContaining({ employeeId: 'resource-e' })
    );
    expect(
      (await platform.audit.recent('phoenix', 5)).map((event) => event.action)
    ).toEqual(['manager_membership.included', 'manager_membership.reverted', 'manager_membership.excluded']);
  });

  it('returns undo tokens for manager edits and applies chat actions with validation and roles', async () => {
    const app = server();
    const included = (
      await app.inject({
        method: 'POST',
        url: '/v1/teams/phoenix/manager-overrides/membership',
        headers: as('MANAGER'),
        payload: { employeeId: 'resource-e', action: 'INCLUDE', reason: 'Temporary mobile support' }
      })
    ).json<{ summary: string; undoToken: string }>();
    expect(included.summary).toBe('Added Resource E (from atlas) to the Team Phoenix planning team.');
    const undo = {
      method: 'POST' as const,
      url: '/v1/teams/phoenix/manager-overrides/undo',
      headers: as('MANAGER'),
      payload: { token: included.undoToken }
    };
    expect((await app.inject(undo)).json()).toEqual({ summary: `Undid: ${included.summary}` });
    expect((await app.inject(undo)).statusCode).toBe(409);

    const action = await app.inject({
      method: 'POST',
      url: '/v1/assistant/actions',
      headers: as('MANAGER', 'alice'),
      payload: { action: { kind: 'SAVE_LEAVE', employeeId: 'resource-b', startDate: '2026-12-01', hoursPerDay: '4' } }
    });
    expect(action.json<{ text: string; edit: { undoToken: string } }>()).toMatchObject({
      text: expect.stringContaining('Recorded leave for Resource B: Dec 1 (4 h per day).'),
      edit: { undoToken: expect.any(String) }
    });
    const forbidden = await app.inject({
      method: 'POST',
      url: '/v1/assistant/actions',
      headers: as('TEAM_LEAD'),
      payload: { action: { kind: 'REVERT_PLANNING' } }
    });
    expect(forbidden.statusCode).toBe(403);
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/assistant/actions',
      headers: as('MANAGER'),
      payload: { action: { kind: 'DROP_TABLE' } }
    });
    expect(invalid.statusCode).toBe(400);

    const spec = (await app.inject({ url: '/openapi.json' })).json<{
      paths: Record<string, Record<string, Record<string, unknown>>>;
    }>();
    expect(spec.paths['/v1/teams/{teamId}/manager-overrides/leave'].post['x-openai-isConsequential']).toBe(true);
    expect(spec.paths['/v1/teams/{teamId}/manager-overrides/leave'].get['x-openai-isConsequential']).toBeUndefined();
  });

  it('links Jira keys in work lists and assistant tables', async () => {
    const app = server();
    const page = (await app.inject({ url: '/v1/teams/phoenix/work-items?limit=1', headers: as('VIEWER') })).json<{
      items: { id: string; url: string }[];
    }>();
    expect(page.items[0]).toMatchObject({ id: 'PDS-117632', url: 'https://jira.example.com/browse/PDS-117632' });
    const reply = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/messages',
        headers: as('MANAGER'),
        payload: { message: 'Show me open Jira' }
      })
    ).json<{ presentation: { tables: { rows: { url?: string }[][] }[] } }>();
    expect(reply.presentation.tables[0].rows[0][0].url).toBe('https://jira.example.com/browse/PDS-117632');
  });

  it('rejects team member edits without manager access', async () => {
    const app = server();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/teams/phoenix/manager-overrides/leave',
      headers: as('TEAM_LEAD'),
      payload: {
        employeeId: 'resource-b',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
        reason: 'Reported leave'
      }
    });
    expect(response.statusCode).toBe(403);
  });

  it('returns a skill-aware estimate for a specific sprint', async () => {
    const app = server();
    const response = await app.inject({
      url: '/v1/teams/phoenix/sprints/Sprint%2042/estimate',
      headers: as('TEAM_LEAD')
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      sprintName: 'Sprint 42',
      estimates: {
        p50: { requiredWorkingDays: expect.any(Number), requiredHours: expect.any(Number) }
      }
    });
  });

  it('filters Jira work by workflow, epic and fix version', async () => {
    const app = server();
    const preQa = await app.inject({
      url: '/v1/teams/phoenix/work-items?statusName=Pre-QA',
      headers: as('VIEWER')
    });
    expect(preQa.json<{ items: { id: string; statusName?: string }[] }>().items).toEqual([
      expect.objectContaining({ id: 'PDS-117645', statusName: 'Pre-QA' }),
      expect.objectContaining({ id: 'PDS-117650', statusName: 'Pre-QA' })
    ]);

    const bugs = await app.inject({
      url: '/v1/teams/phoenix/work-items?filter=BUGS&epicId=PDS-117632&version=2026.12',
      headers: as('VIEWER')
    });
    expect(bugs.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual(['PDS-117645']);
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
