import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { AgentReply } from '@planner/intelligence';
import { alertCard, answerCard, approvalCard, digestCard } from '../src/cards.js';
import { principalForTeamsUser, relayAssistantScope } from '../src/identity.js';

const decision: AgentReply = {
  text: '**Decision: AT RISK**\nCurrently the earliest calculable completion is Dec 21.\n\n**Date context**\n- As of: Nov 20, 2026 (2026-11-20)',
  threadId: 'conv-1',
  intent: 'DELIVERY_PLAN',
  usedModel: false,
  issues: [],
  verdict: 'AT_RISK'
};

describe('Teams cards', () => {
  it('summarises the week with dates, risks, forecast accuracy and feedback', () => {
    const card = digestCard(
      {
        week: '2026-W48',
        teamName: 'Team Phoenix',
        epicId: 'PDS-117632',
        targetDate: '2026-12-17',
        completionDate: '2026-12-21',
        health: 'AT_RISK',
        riskIndex: 62,
        shortfallHours: 12,
        risks: [{ severity: 'HIGH', message: 'React Native work is 12 h short.' }],
        recommendations: ['Defer TASK-3'],
        calibration: { status: 'OPTIMISTIC', predictions: 12, p85Coverage: 0.58 },
        feedback: { positive: 4, negative: 1 }
      },
      'https://planner.example.com'
    );
    const text = JSON.stringify(card);
    expect(text).toContain('Dec 21, 2026');
    expect(text).toContain('not a probability');
    expect(text).toContain('58% of 12 past forecasts');
    expect(text).toContain('treat dates with extra caution');
    expect(text).toContain('4 helpful, 1 not helpful');
  });
  it('leads with the decision and keeps evidence behind a Why? toggle', () => {
    const card = answerCard(decision) as unknown as {
      body: { text?: string; id?: string; isVisible?: boolean; color?: string }[];
      actions: { title: string; verb?: string }[];
    };
    expect(card.body[0]).toMatchObject({ text: 'Decision: AT RISK', color: 'Warning' });
    expect(card.body.find((element) => element.id === 'evidence')?.isVisible).toBe(false);
    expect(card.actions.map((action) => action.title)).toEqual([
      'Why?',
      'Recovery plan',
      '👍 Helpful',
      '👎 Not helpful'
    ]);
  });

  it('adds manager date inputs and a save action when evidence is missing', () => {
    const card = answerCard({
      ...decision,
      verdict: 'NOT_ENOUGH_DATA',
      missingInputs: [
        { name: 'planningStartDate', label: 'Development start date', type: 'date', required: true },
        { name: 'planningEndDate', label: 'Development end date', type: 'date', required: true }
      ]
    }) as unknown as { body: { type: string; id?: string }[]; actions: { verb?: string }[] };
    expect(card.body.filter((item) => item.type === 'Input.Date').map((item) => item.id)).toEqual([
      'planningStartDate',
      'planningEndDate'
    ]);
    expect(card.actions.some((action) => action.verb === 'save_planning_inputs')).toBe(true);
  });

  it('shows sprint KPIs and a range table with a rich-view link', () => {
    const card = answerCard(
      {
        ...decision,
        intent: 'SPRINT_BANDWIDTH',
        sprintEstimate: {
          sprintName: 'Sprint 42',
          startDate: '2026-11-23',
          endDate: '2026-12-06',
          scheduleStartDate: '2026-11-23',
          sprintWorkingDays: 10,
          workItemCount: 7,
          configuredRemainingHours: 120,
          status: 'OK',
          calibration: 'CALIBRATED',
          estimates: {
            p25: {
              requiredHours: 100,
              completionDate: '2026-12-02',
              requiredWorkingDays: 8,
              availableCapacityHours: 200,
              skillShortfallHours: 0,
              withinSprint: true
            },
            p50: {
              requiredHours: 120,
              completionDate: '2026-12-04',
              requiredWorkingDays: 10,
              availableCapacityHours: 200,
              skillShortfallHours: 0,
              withinSprint: true
            },
            p75: {
              requiredHours: 145,
              completionDate: '2026-12-08',
              requiredWorkingDays: 12,
              availableCapacityHours: 200,
              skillShortfallHours: 0,
              withinSprint: false
            }
          },
          evidence: [],
          assumptions: []
        }
      },
      'https://planner.example.com'
    );
    const text = JSON.stringify(card);
    expect(text).toContain('ColumnSet');
    expect(text).toContain('FactSet');
    expect(text).toContain('Open graph & table');
  });

  it('renders presentation KPIs and tables with clickable Jira keys', () => {
    const card = answerCard(
      {
        ...decision,
        text: '**Open Jira work — Team Phoenix**\n3 matching open Jira items.',
        intent: 'WORK_OVERVIEW',
        verdict: undefined,
        presentation: {
          title: 'Open Jira work',
          kpis: [
            { label: 'Open items', value: '3', detail: 'Current connector scope' },
            { label: 'Remaining effort', value: '42 h', tone: 'warning' }
          ],
          tables: [
            {
              title: 'Jira work',
              columns: ['Key', 'Summary', 'Status'],
              rows: [
                [{ text: 'PDS-117645', jiraKey: 'PDS-117645' }, { text: 'Fix planner workflow' }, { text: 'Pre-QA' }]
              ]
            }
          ],
          note: 'Jira work is live.'
        }
      },
      undefined,
      'https://contoso.atlassian.net/'
    );
    const serialized = JSON.stringify(card);

    expect(serialized).toContain('"type":"ColumnSet"');
    expect(serialized).toContain('"type":"Table"');
    expect(serialized).toContain('"title":"PDS-117645"');
    expect(serialized).toContain('https://contoso.atlassian.net/browse/PDS-117645');
    expect(serialized).toContain('Jira work is live.');
  });

  it('renders compact Relay rows and their focused dashboard links', () => {
    const card = answerCard({
      text: 'Published Jira work in Sprint 43: 8 stories, 1 closed.',
      threadId: 'relay-conversation',
      usedModel: false,
      issues: [],
      presentation: {
        tables: [
          {
            title: 'Relay Jira assignments',
            columns: ['Work item', 'Owner', 'Status', 'Left'],
            rows: [
              [
                {
                  text: 'MOB-182 Session reliability',
                  jiraKey: 'MOB-182',
                  url: 'http://localhost:5173/planning/progress?jira=MOB-182'
                },
                { text: 'Priya Nair' },
                { text: 'Blocked' },
                { text: '8h' }
              ]
            ]
          }
        ]
      }
    });
    const serialized = JSON.stringify(card);
    expect(serialized).toContain('http://localhost:5173/planning/progress?jira=MOB-182');
    expect(serialized).toContain('"columns"');
    expect(serialized).toContain('"width":3');
    expect(serialized).not.toContain('Version');
    expect(serialized).not.toContain('"text":"Sprint"');
  });
  it('renders charts with fallbacks, row edit buttons, show-card forms and undo', () => {
    const token = '7f1c2b4e-1d2a-4c3b-9a8e-123456789abc';
    const card = answerCard({
      ...decision,
      text: '**Team Phoenix members**\nAs of: Nov 20, 2026',
      intent: 'TEAM_ROSTER',
      verdict: undefined,
      edit: { summary: 'Added Resource E.', undoToken: token },
      presentation: {
        title: 'Team roster and bandwidth',
        charts: [
          {
            kind: 'stacked',
            title: 'Member bandwidth (h)',
            unit: 'h',
            series: ['Assigned work', 'Unassigned capacity'],
            rows: [{ label: 'Resource A', values: [64, 62] }]
          },
          {
            kind: 'bar',
            title: 'Remaining effort by assignee (h)',
            unit: 'h',
            points: [{ label: 'Resource A', value: 64 }]
          },
          { kind: 'gauge', title: 'Epic effort complete', value: 28, max: 100, unit: '%' }
        ],
        tables: [
          {
            title: 'Team members',
            columns: ['Member', 'Action'],
            rows: [
              [
                { text: 'Resource A' },
                {
                  text: 'Remove',
                  action: {
                    label: 'Remove Resource A',
                    request: { kind: 'EXCLUDE_MEMBER', employeeId: 'resource-a' },
                    destructive: true
                  }
                }
              ]
            ]
          }
        ],
        forms: [
          {
            id: 'include_member',
            title: 'Add a team member',
            submitLabel: 'Add to plan',
            kind: 'INCLUDE_MEMBER',
            fields: [
              {
                name: 'employeeId',
                label: 'Person',
                type: 'choice',
                required: true,
                choices: [{ value: 'resource-e', label: 'Resource E — Mobile Engineer (atlas)' }]
              }
            ]
          }
        ]
      }
    }) as unknown as { body: Record<string, unknown>[]; actions: Record<string, unknown>[] };

    const charts = card.body.filter((element) => String(element.type).startsWith('Chart.'));
    expect(charts.map((element) => element.type)).toEqual([
      'Chart.HorizontalBar.Stacked',
      'Chart.HorizontalBar',
      'Chart.Gauge'
    ]);
    expect(charts.every((element) => (element.fallback as { type: string }).type === 'FactSet')).toBe(true);
    const serialized = JSON.stringify(card);
    expect(serialized).toContain('"verb":"manager_edit"');
    expect(serialized).toContain('"employeeId":"resource-a"');
    const showCard = card.actions.find((action) => action.type === 'Action.ShowCard') as {
      title: string;
      card: { body: { type: string; id?: string }[]; actions: { verb: string; data: Record<string, string> }[] };
    };
    expect(showCard.title).toBe('Add a team member');
    expect(showCard.card.body).toContainEqual(
      expect.objectContaining({ type: 'Input.ChoiceSet', id: 'include_member.employeeId', style: 'filtered' })
    );
    expect(showCard.card.actions[0]).toMatchObject({
      verb: 'manager_edit',
      data: { kind: 'INCLUDE_MEMBER', formId: 'include_member' }
    });
    expect(card.actions).toContainEqual(
      expect.objectContaining({ title: 'Undo', verb: 'manager_edit', data: { kind: 'UNDO', token } })
    );
    expect(card.actions[0]).toMatchObject({ type: 'Action.ToggleVisibility', title: 'Details' });
  });

  it('keeps a large Jira answer under the Teams card size limit', () => {
    const rows = Array.from({ length: 50 }, (_, index) => [
      {
        text: `PDS-${117600 + index}`,
        jiraKey: `PDS-${117600 + index}`,
        url: `https://jira.example.com/browse/PDS-${117600 + index}`
      },
      { text: `Work item ${index} with a reasonably long summary for the table` },
      { text: 'In Progress' },
      { text: 'Resource A' },
      { text: '2026.12' },
      { text: 'Sprint 42' },
      { text: '8 h' }
    ]);
    const card = answerCard({
      ...decision,
      verdict: undefined,
      text: '**Open Jira items**\n50 matching open Jira items.',
      presentation: {
        title: 'Open Jira items',
        kpis: [{ label: 'Open items', value: '50' }],
        charts: [
          {
            kind: 'bar',
            title: 'Remaining effort by assignee (h)',
            unit: 'h',
            points: Array.from({ length: 20 }, (_, index) => ({ label: `Person ${index}`, value: index }))
          }
        ],
        tables: [
          {
            title: 'Jira work',
            columns: ['Key', 'Summary', 'Status', 'Assignee', 'Version', 'Sprint', 'Remaining'],
            rows
          }
        ]
      }
    });
    const serialized = JSON.stringify(card);
    expect(serialized.length).toBeLessThan(28_000);
    expect(serialized).toContain('Showing the first 20 of 50 rows.');
  });

  it('asks for explicit approval with approve and reject actions', () => {
    const card = approvalCard(
      {
        kind: 'APPROVAL',
        action: 'ADD_JIRA_COMMENT',
        tool: 'add_jira_comment',
        input: { workItemId: 'TASK-4', text: 'x' },
        summary: 'Add this comment to TASK-4.'
      },
      'conv-1'
    ) as unknown as { actions: { verb: string; data: { approved: boolean } }[] };
    expect(card.actions.map((action) => [action.verb, action.data.approved])).toEqual([
      ['approval', true],
      ['approval', false]
    ]);
  });

  it('caps alert lists and links to the dashboard', () => {
    const alerts = Array.from({ length: 8 }, (_, index) => ({ severity: 'HIGH', message: `Risk ${index}` }));
    const card = alertCard('Team Phoenix', alerts, 'https://dash.example.com') as unknown as {
      body: unknown[];
      actions: { type: string }[];
    };
    expect(card.body).toHaveLength(8);
    expect(card.actions.some((action) => action.type === 'Action.OpenUrl')).toBe(true);
  });
});

describe('Teams app package', () => {
  it('exposes scoped Jira work queries to the declarative agent', async () => {
    const base = new URL('../appPackage/', import.meta.url);
    const plugin = JSON.parse(await readFile(new URL('ai-plugin.json', base), 'utf8')) as {
      functions: { name: string }[];
      runtimes: { run_for_functions: string[] }[];
    };
    const openapi = JSON.parse(await readFile(new URL('openapi.json', base), 'utf8')) as {
      paths: Record<string, { get?: { parameters: { name: string }[] } }>;
    };
    expect(plugin.functions.map((entry) => entry.name)).toContain('listWorkItems');
    expect(plugin.runtimes[0].run_for_functions).toContain('listWorkItems');
    expect(openapi.paths['/v1/teams/{teamId}/work-items'].get?.parameters.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['filter', 'epicId', 'version', 'statusName'])
    );
  });

  it('requires a Copilot confirmation for every planner-only edit action', async () => {
    const base = new URL('../appPackage/', import.meta.url);
    const plugin = JSON.parse(await readFile(new URL('ai-plugin.json', base), 'utf8')) as {
      functions: { name: string; capabilities?: { confirmation?: { body: string } } }[];
      runtimes: { run_for_functions: string[] }[];
    };
    const openapi = JSON.parse(await readFile(new URL('openapi.json', base), 'utf8')) as {
      paths: Record<string, Record<string, { operationId: string; 'x-openai-isConsequential'?: boolean }>>;
    };
    const operations = Object.values(openapi.paths).flatMap((methods) => Object.values(methods));
    const names = plugin.functions.map((entry) => entry.name);
    expect([...plugin.runtimes[0].run_for_functions].sort()).toEqual([...names].sort());
    for (const name of names) expect(operations.map((operation) => operation.operationId)).toContain(name);
    const consequential = operations
      .filter((operation) => operation['x-openai-isConsequential'] && names.includes(operation.operationId))
      .map((operation) => operation.operationId);
    expect(consequential).toEqual(
      expect.arrayContaining([
        'saveManagerMembershipOverride',
        'saveManagerLeaveOverride',
        'saveManagerPlanningSettings',
        'undoManagerEdit'
      ])
    );
    for (const name of consequential)
      expect(plugin.functions.find((entry) => entry.name === name)?.capabilities?.confirmation?.body).toMatch(
        /undone|restores/
      );
  });
});

describe('Teams identity', () => {
  it('maps assigned roles and defaults safely', () => {
    const config = {
      teamId: 'phoenix',
      defaultRole: 'TEAM_LEAD' as const,
      assignments: { 'oid-1': ['MANAGER' as const] }
    };
    expect(principalForTeamsUser('oid-1', config)).toEqual({
      userId: 'oid-1',
      roles: ['MANAGER'],
      teamIds: ['phoenix']
    });
    expect(principalForTeamsUser('oid-2', config).roles).toEqual(['TEAM_LEAD']);
    expect(principalForTeamsUser(undefined, config).roles).toEqual(['VIEWER']);
  });

  it('routes Program Managers to the all-team assistant scope', () => {
    const config = {
      teamId: 'phoenix',
      defaultRole: 'PROGRAM' as const,
      assignments: {}
    };
    const principal = principalForTeamsUser('program-oid', config);
    expect(principal.teamIds).toEqual(['*']);
    expect(relayAssistantScope(principal)).toBe('program');
    expect(relayAssistantScope({ ...principal, roles: ['MANAGER'], teamIds: ['phoenix'] })).toBe('team');
  });
});
