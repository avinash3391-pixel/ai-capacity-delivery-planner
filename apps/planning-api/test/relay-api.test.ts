import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { createMemoryDataPlatform, RelayService } from '@planner/data';
import { createRelayNetwork, relayCalendar } from '@planner/fixtures';
import { CapacityPlannerAgent, createPlanningTools, developmentAuthenticator } from '@planner/intelligence';
import { buildServer } from '../src/server.js';

function server() {
  const platform = createMemoryDataPlatform();
  const datasets = new MockPlanningDatasetProvider();
  return buildServer({
    datasets,
    registry: createPlanningTools(),
    agent: new CapacityPlannerAgent(datasets, undefined, { models: null }),
    platform,
    epicId: 'PDS-117632',
    authenticate: developmentAuthenticator('phoenix'),
    relay: new RelayService({
      store: platform.relay,
      calendar: relayCalendar,
      seed: createRelayNetwork,
      audit: platform.audit
    })
  }).app;
}

const as = (team: string, roles = 'MANAGER') => ({
  'x-dev-user': `${team}-lead`,
  'x-dev-roles': roles,
  'x-dev-teams': team
});

describe('relay API', () => {
  it('serves the team workspace and enforces team access', async () => {
    const app = server();
    const ok = await app.inject({ url: '/v1/relay/teams/phoenix/workspace', headers: as('phoenix') });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().perSprint['43'].totals).toEqual({ cap: 360, used: 132 });
    expect((await app.inject({ url: '/v1/relay/teams/phoenix/workspace', headers: as('nova') })).statusCode).toBe(403);
    const spec = (await app.inject({ url: '/openapi.json' })).json<{ paths: Record<string, unknown> }>();
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/v1/relay/teams/{teamId}/commands', '/v1/relay/exchange/commands'])
    );
  });

  it('serves a read-only all-team portfolio and assistant to Program Managers', async () => {
    const app = server();
    const headers = as('phoenix', 'PROGRAM');
    const portfolio = await app.inject({
      url: '/v1/relay/program/portfolio?sprint=43',
      headers
    });
    expect(portfolio.statusCode).toBe(200);
    expect(portfolio.json().scope).toBe('program');
    expect(portfolio.json().readOnly).toBe(true);
    expect(portfolio.json().teams.map((team: { id: string }) => team.id)).toHaveLength(5);
    expect(portfolio.json().teams.every((team: { canManage: boolean }) => team.canManage === false)).toBe(true);

    const answer = await app.inject({
      method: 'POST',
      url: '/v1/relay/program/assistant',
      headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify({ question: 'Which teams have capacity?', sprint: 43 })
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      grounded: true,
      orchestration: { intent: 'capacity', usedModel: false, tools: expect.arrayContaining(['portfolio']) }
    });
    expect(answer.json().text).toContain('5 teams');

    expect(
      (await app.inject({ url: '/v1/relay/program/portfolio?sprint=43', headers: as('phoenix') })).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/relay/teams/phoenix/commands',
          headers: { ...headers, 'content-type': 'application/json' },
          payload: JSON.stringify({ command: { kind: 'set-goal', goal: 'Not allowed' } })
        })
      ).statusCode
    ).toBe(403);
  });

  it('validates commands, rejects viewers and stale versions', async () => {
    const app = server();
    const command = (body: unknown, headers = as('phoenix')) =>
      app.inject({
        method: 'POST',
        url: '/v1/relay/teams/phoenix/commands',
        headers: { ...headers, 'content-type': 'application/json' },
        payload: JSON.stringify(body)
      });
    expect((await command({ command: { kind: 'set-reserve', reserve: 99 } })).statusCode).toBe(400);
    expect((await command({ command: { kind: 'set-goal', goal: 'Ship' } }, as('phoenix', 'VIEWER'))).statusCode).toBe(
      403
    );
    const first = await command({ command: { kind: 'set-goal', goal: 'Ship offline' }, expectedVersion: 1 });
    expect(first.statusCode).toBe(200);
    expect(first.json().view.workspace.goal).toBe('Ship offline');
    expect((await command({ command: { kind: 'set-goal', goal: 'Again' }, expectedVersion: 1 })).statusCode).toBe(409);
  });

  it('previews leave impact and answers what-if questions from the engine', async () => {
    const app = server();
    const preview = await app.inject({
      method: 'POST',
      url: '/v1/relay/teams/phoenix/scenario/preview',
      headers: { ...as('phoenix'), 'content-type': 'application/json' },
      payload: JSON.stringify({ memberId: 'priya', start: '2026-12-24', end: '2026-12-31' })
    });
    expect(preview.json().lostBySprint).toEqual([{ sprintId: 44, hours: 30 }]);
    const answer = await app.inject({
      method: 'POST',
      url: '/v1/relay/teams/phoenix/assistant',
      headers: { ...as('phoenix'), 'content-type': 'application/json' },
      payload: JSON.stringify({
        question: 'What if Priya takes five days of leave?',
        history: [{ role: 'user', content: 'Keep the AHA-101 target in view.' }]
      })
    });
    expect(answer.json()).toMatchObject({
      grounded: true,
      text: expect.stringMatching(/Priya Nair away 10 Dec – 16 Dec removes 30h/),
      orchestration: { intent: 'scenario', routedBy: 'rules', usedModel: false }
    });
  });

  it('runs the exchange lifecycle with masked identities and both managers', async () => {
    const app = server();
    const post = (team: string, command: unknown) =>
      app.inject({
        method: 'POST',
        url: '/v1/relay/exchange/commands',
        headers: { ...as(team), 'content-type': 'application/json' },
        payload: JSON.stringify({ command })
      });
    const matches = (
      await app.inject({ url: '/v1/relay/exchange/requests/REQ-102/matches', headers: as('nova') })
    ).json();
    expect(matches[0].person).toMatchObject({ name: null, alias: 'OR-10' });
    expect(
      (
        await post('nova', {
          kind: 'propose',
          requestId: 'REQ-102',
          donorTeamId: 'orion',
          personId: matches[0].personId,
          consolidate: false
        })
      ).statusCode
    ).toBe(200);
    const proposalId = (await app.inject({ url: '/v1/relay/exchange?sprint=45', headers: as('nova') })).json()
      .proposals[0].id;
    expect((await post('nova', { kind: 'approve-donor', proposalId })).statusCode).toBe(403);
    expect((await post('orion', { kind: 'approve-donor', proposalId })).statusCode).toBe(200);
    expect((await post('nova', { kind: 'activate', proposalId })).statusCode).toBe(200);
    const exchange = (await app.inject({ url: '/v1/relay/exchange?sprint=45', headers: as('nova') })).json();
    expect(exchange.requests.find((request: { id: string }) => request.id === 'REQ-102').status).toBe('Filled');
    expect(exchange.loans[0].person.name).toBe('Sara Khan');
  });
});
