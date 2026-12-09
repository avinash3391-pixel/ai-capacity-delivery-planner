import { afterEach, describe, expect, it, vi } from 'vitest';
import { AhaProvider, JiraProvider, WorkdayProvider } from '../src/real-connectors.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('JiraProvider', () => {
  it('maps Jira issues and blocking links into planning data', async () => {
    const fetchMock = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            isLast: true,
            issues: [
              {
                key: 'APP-42',
                fields: {
                  summary: 'Mobile checkout',
                  description: {
                    type: 'doc',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Checkout for mobile users.' }] }]
                  },
                  issuetype: { name: 'Bug' },
                  priority: { name: 'Highest' },
                  status: { name: 'Pre-QA', statusCategory: { key: 'indeterminate' } },
                  fixVersions: [{ name: '2026.12' }],
                  labels: ['mobile', 'release-candidate'],
                  assignee: { accountId: 'worker-1', displayName: 'Taylor Smith' },
                  duedate: '2026-10-30',
                  timetracking: { originalEstimateSeconds: 7200, remainingEstimateSeconds: 3600 },
                  customfield_10050: ['React Native', { value: 'TypeScript' }],
                  customfield_sprint: [{ name: 'Sprint 41' }, { name: 'Sprint 42' }],
                  customfield_carryover: { value: 'Yes' },
                  issuelinks: [
                    {
                      type: { name: 'Blocks' },
                      inwardIssue: {
                        key: 'API-7',
                        fields: { summary: 'Checkout API', duedate: '2026-10-20', status: { name: 'At Risk' } }
                      }
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new JiraProvider({
      baseUrl: 'https://example.atlassian.net',
      email: 'planner@example.com',
      token: 'secret',
      jql: 'project = APP',
      requiredSkillsField: 'customfield_10050',
      sprintField: 'customfield_sprint',
      carryOverField: 'customfield_carryover'
    });

    await expect(provider.getWorkItems()).resolves.toEqual([
      expect.objectContaining({
        id: 'APP-42',
        title: 'Mobile checkout',
        description: 'Checkout for mobile users.',
        type: 'BUG',
        priority: 'CRITICAL',
        estimateHours: 2,
        remainingHours: 1,
        requiredSkills: ['React Native', 'TypeScript'],
        assignedEmployeeId: 'worker-1',
        assigneeName: 'Taylor Smith',
        sprintName: 'Sprint 42',
        statusName: 'Pre-QA',
        fixVersions: ['2026.12'],
        labels: ['mobile', 'release-candidate'],
        isCarryOver: true,
        status: 'IN_PROGRESS',
        dependencyIds: ['API-7']
      })
    ]);
    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        body: expect.stringContaining('"customfield_sprint"')
      })
    );
    await expect(provider.getDependencies()).resolves.toEqual([
      expect.objectContaining({
        id: 'API-7',
        status: 'AT_RISK',
        forecastDate: '2026-10-20'
      })
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('WorkdayProvider', () => {
  it('authenticates and maps a canonical custom report', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = input.toString();
      if (url.endsWith('/token'))
        return new Response(JSON.stringify({ access_token: 'access-token' }), { status: 200 });
      return new Response(
        JSON.stringify({
          Report_Entry: [
            {
              employeeId: 'worker-1',
              employeeName: 'Taylor Smith',
              teamId: 'phoenix',
              role: 'Engineer',
              capacityHours: '160',
              unavailableHours: 8,
              committedHours: 40,
              skills: 'Java|ADVANCED|6, React Native|INTERMEDIATE|2'
            }
          ]
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new WorkdayProvider({
      tokenUrl: 'https://workday.example.com/token',
      reportUrl: 'https://workday.example.com/report',
      clientId: 'client-id',
      clientSecret: 'client-secret'
    });

    await expect(provider.getEmployees()).resolves.toEqual([
      {
        id: 'worker-1',
        name: 'Taylor Smith',
        teamId: 'phoenix',
        role: 'Engineer',
        capacityHours: 160,
        unavailableHours: 8,
        committedHours: 40,
        skills: [
          { name: 'Java', level: 'ADVANCED', yearsExperience: 6, source: 'WORKDAY' },
          { name: 'React Native', level: 'INTERMEDIATE', yearsExperience: 2, source: 'WORKDAY' }
        ]
      }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer access-token' })
      })
    );
  });
});

describe('AhaProvider', () => {
  it('maps a feature to its linked Jira item and portfolio fields', async () => {
    const fetchMock = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            features: [
              {
                reference_num: 'APP-10',
                name: 'Mobile checkout',
                release: { release_date: '2026-11-15' },
                integration_fields: [{ name: 'Jira Key', value: 'PDS-120851' }],
                custom_fields: [{ key: 'strategic_priority', value: 'High' }]
              }
            ],
            pagination: { current_page: 1, total_pages: 1 }
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AhaProvider({
      baseUrl: 'https://example.aha.io',
      token: 'secret',
      jiraIntegrationField: 'Jira Key',
      priorityCustomField: 'strategic_priority'
    });

    await expect(provider.getPortfolioItems()).resolves.toEqual([
      {
        id: 'APP-10',
        name: 'Mobile checkout',
        jiraIssueId: 'PDS-120851',
        priority: 'HIGH',
        targetDate: '2026-11-15',
        source: { system: 'AHA', recordId: 'APP-10', kind: 'ACTUAL' }
      }
    ]);
    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer secret' })
      })
    );
  });
});
