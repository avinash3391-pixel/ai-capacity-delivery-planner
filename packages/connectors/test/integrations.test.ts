import { describe, expect, it, vi } from 'vitest';
import type { AccessToken, TokenCredential } from '@azure/identity';
import { mockPlanningDataset } from '@planner/fixtures';
import { buildDeliveryPlan, validateDeliveryAssessment } from '@planner/planning';
import { ResilientHttpClient } from '../src/http.js';
import { AhaProvider } from '../src/aha.js';
import { GraphMeetingLoadProvider } from '../src/graph.js';
import { JiraProvider } from '../src/jira.js';
import { WorkdayProvider } from '../src/workday.js';
import { EnterprisePlanningDatasetProvider } from '../src/provider.js';

const http = (fetchImpl: typeof fetch) =>
  new ResilientHttpClient({ service: 'Test', fetchImpl, sleep: async () => undefined, maxRetries: 0 });

describe('Jira v2 mapping', () => {
  it('maps parents, in-scope blockers, changelog carry-over and completed-work history', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        isLast: true,
        issues: [
          {
            key: 'APP-1',
            fields: {
              summary: 'Payments API',
              issuetype: { name: 'Task' },
              status: { name: 'Done', statusCategory: { key: 'done' } },
              parent: { key: 'APP-100' },
              created: '2026-10-01T10:00:00.000+0000',
              resolutiondate: '2026-10-09T10:00:00.000+0000',
              timetracking: { originalEstimateSeconds: 36000, timeSpentSeconds: 43200 }
            },
            changelog: {
              histories: [
                {
                  created: '2026-10-02T09:00:00.000+0000',
                  items: [{ field: 'status', fromString: 'To Do', toString: 'In Progress' }]
                }
              ]
            }
          },
          {
            key: 'APP-2',
            fields: {
              summary: 'Mobile screen',
              issuetype: { name: 'Story' },
              status: { name: 'To Do', statusCategory: { key: 'new' } },
              parent: { key: 'APP-100' },
              issuelinks: [
                { type: { name: 'Blocks' }, inwardIssue: { key: 'APP-1' } },
                { type: { name: 'Blocks' }, inwardIssue: { key: 'EXT-9', fields: { summary: 'Vendor SDK' } } }
              ]
            },
            changelog: {
              histories: [
                {
                  created: '2026-10-20T09:00:00.000+0000',
                  items: [{ field: 'Sprint', fromString: 'Sprint 40', toString: 'Sprint 41' }]
                }
              ]
            }
          }
        ]
      })
    );
    const jira = new JiraProvider({
      baseUrl: 'https://x.atlassian.net',
      token: 't',
      jql: 'parent = APP-100',
      http: http(fetchImpl)
    });

    const [done, story] = await jira.getWorkItems();
    expect(done).toMatchObject({ parentWorkItemId: 'APP-100', startedDate: '2026-10-02', completedDate: '2026-10-09' });
    expect(story).toMatchObject({
      blockedByWorkItemIds: ['APP-1'],
      dependencyIds: ['EXT-9'],
      carryOverCount: 1,
      isCarryOver: true
    });
    await expect(jira.getDependencies()).resolves.toEqual([
      expect.objectContaining({ id: 'EXT-9', forecastDate: 'unknown' })
    ]);
    await expect(jira.getCompletedWork()).resolves.toEqual([
      expect.objectContaining({ id: 'APP-1', estimateHours: 10, actualHours: 12, startedDate: '2026-10-02' })
    ]);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ expand: 'changelog' });
  });

  it('reads sprints from the Agile board API', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        isLast: true,
        values: [
          { name: 'Sprint 42', state: 'active', startDate: '2026-11-23T00:00:00Z', endDate: '2026-12-06T00:00:00Z' }
        ]
      })
    );
    const jira = new JiraProvider({
      baseUrl: 'https://x.atlassian.net',
      token: 't',
      jql: 'x',
      boardId: '7',
      http: http(fetchImpl)
    });

    await expect(jira.getSprints()).resolves.toEqual([
      { name: 'Sprint 42', state: 'ACTIVE', startDate: '2026-11-23', endDate: '2026-12-06' }
    ]);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/rest/agile/1.0/board/7/sprint');
  });
});

describe('Workday v2 mapping', () => {
  it('reads absences, FTE, identity crosswalk and validated skills in calendar mode', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/token')) return Response.json({ access_token: 'a' });
      if (url.endsWith('/absences'))
        return Response.json([{ employeeId: 'w1', startDate: '2026-12-01', endDate: '2026-12-02' }]);
      return Response.json([
        {
          employeeId: 'w1',
          employeeName: 'Taylor',
          teamId: 'phoenix',
          fte: '0.8',
          email: 'taylor@example.com',
          jiraAccountId: 'acc-1',
          managerId: 'm1',
          skills: [{ name: 'Java', level: 'ADVANCED', validatedDate: '2026-10-01' }]
        }
      ]);
    });
    const workday = new WorkdayProvider({
      tokenUrl: 'https://wd/token',
      reportUrl: 'https://wd/report',
      absenceReportUrl: 'https://wd/absences',
      clientId: 'c',
      clientSecret: 's',
      capacityMode: 'calendar',
      http: http(fetchImpl)
    });

    const [employee] = await workday.getEmployees();
    expect(employee).toMatchObject({
      fte: 0.8,
      managerId: 'm1',
      externalIds: { jira: 'acc-1', email: 'taylor@example.com' },
      leavePeriods: [{ startDate: '2026-12-01', endDate: '2026-12-02', kind: 'APPROVED' }],
      skills: [{ name: 'Java', source: 'MANAGER_VALIDATED', validatedDate: '2026-10-01' }]
    });
    expect(employee.capacityHours).toBeUndefined();
    expect(workday.providesLeaveSchedule).toBe(true);
  });
});

describe('Aha! versions', () => {
  it('uses v3 cursor pagination and falls back to v1 when v3 rejects the request', async () => {
    const v3 = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        records: [{ reference_num: 'APP-1', name: 'Checkout', custom_fields: { priority: 'High' } }],
        pagination: { has_more: false }
      })
    );
    const ahaV3 = new AhaProvider({
      baseUrl: 'https://x.aha.io',
      token: 't',
      apiVersion: 'v3',
      priorityCustomField: 'priority',
      http: http(v3)
    });
    await expect(ahaV3.getPortfolioItems()).resolves.toEqual([
      expect.objectContaining({ id: 'APP-1', priority: 'HIGH' })
    ]);
    expect(ahaV3.lastApiVersion).toBe('v3');
    expect(String(v3.mock.calls[0]?.[0])).toContain('/api/v3/features');

    const fallback = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{"error":"fields.unknown"}', { status: 400 }))
      .mockResolvedValueOnce(
        Response.json({
          features: [{ reference_num: 'APP-2', name: 'Legacy' }],
          pagination: { current_page: 1, total_pages: 1 }
        })
      );
    const ahaFallback = new AhaProvider({
      baseUrl: 'https://x.aha.io',
      token: 't',
      apiVersion: 'v3',
      http: http(fallback)
    });
    await expect(ahaFallback.getPortfolioItems()).resolves.toEqual([expect.objectContaining({ id: 'APP-2' })]);
    expect(ahaFallback.lastApiVersion).toBe('v1');
  });
});

describe('Graph meeting load', () => {
  it('aggregates busy working hours to a team average without meeting details', async () => {
    const credential: TokenCredential = {
      getToken: async () => ({ token: 'g', expiresOnTimestamp: Date.now() + 60_000 }) as AccessToken
    };
    const day = (busySlots: number) => '0'.repeat(18) + '2'.repeat(busySlots) + '0'.repeat(30 - busySlots);
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ value: [{ availabilityView: day(4) }, { availabilityView: day(2) }] }));
    const provider = new GraphMeetingLoadProvider({ credential, http: http(fetchImpl) });

    // 2026-11-23 is a Monday: one working day per person; 4 and 2 half-hour busy slots.
    await expect(provider.getTeamMeetingLoad(['a@x.com', 'b@x.com'], '2026-11-23', '2026-11-23')).resolves.toEqual({
      averageMeetingHoursPerDay: 1.5,
      peopleSampled: 2,
      workingDaysSampled: 2
    });
  });
});

describe('graceful degradation', () => {
  const jira = () => {
    const provider = new JiraProvider({ baseUrl: 'https://x.atlassian.net', token: 't', jql: 'x' });
    vi.spyOn(provider, 'getWorkItems').mockResolvedValue(structuredClone(mockPlanningDataset.workItems));
    vi.spyOn(provider, 'getDependencies').mockResolvedValue(structuredClone(mockPlanningDataset.dependencies));
    vi.spyOn(provider, 'getCompletedWork').mockResolvedValue([]);
    vi.spyOn(provider, 'getSprints').mockResolvedValue([]);
    return provider;
  };
  const workday = () =>
    new WorkdayProvider({ tokenUrl: 'https://wd/token', reportUrl: 'https://wd/r', clientId: 'c', clientSecret: 's' });
  const config = {
    teamId: 'phoenix',
    teamName: 'Team Phoenix',
    planningWindow: mockPlanningDataset.planningWindow,
    cacheTtlMs: 0
  };

  it('keeps Jira answers when Workday is down and blocks capacity verdicts', async () => {
    const wd = workday();
    vi.spyOn(wd, 'getEmployeesWithAvailability').mockRejectedValue(new Error('Workday request failed (503)'));
    const dataset = await new EnterprisePlanningDatasetProvider(config, jira(), wd).getDataset();

    expect(dataset.workItems.length).toBeGreaterThan(0);
    expect(dataset.sourceHealth?.workday).toMatchObject({ status: 'DOWN' });
    const assessment = validateDeliveryAssessment(dataset, buildDeliveryPlan(dataset), 'PDS-117632');
    expect(assessment.verdict).toBe('NOT_ENOUGH_DATA');
    expect(assessment.evidence.issues).toContainEqual(
      expect.objectContaining({ code: 'SOURCE_UNAVAILABLE', severity: 'ERROR' })
    );
  });

  it('maps Jira assignees to Workday people through the crosswalk and flags a failed Aha! enrichment', async () => {
    const wd = workday();
    vi.spyOn(wd, 'getEmployeesWithAvailability').mockResolvedValue(
      mockPlanningDataset.employees.map((employee) => ({
        ...employee,
        id: `wd-${employee.id}`,
        externalIds: { jira: employee.id }
      }))
    );
    const aha = new AhaProvider({ baseUrl: 'https://x.aha.io', token: 't' });
    vi.spyOn(aha, 'getPortfolioItems').mockRejectedValue(new Error('Aha! request failed (429)'));

    const dataset = await new EnterprisePlanningDatasetProvider(config, jira(), wd, aha).getDataset();

    expect(dataset.workItems.find((item) => item.id === 'TASK-2')?.assignedEmployeeId).toBe('wd-resource-a');
    expect(dataset.sourceHealth?.aha).toMatchObject({ status: 'DEGRADED' });
    expect(dataset.sourceTimestamps?.aha).toBeUndefined();
  });
});
