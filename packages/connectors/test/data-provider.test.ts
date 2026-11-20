import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_EPIC_ID } from '@planner/planning';
import { loadConfig, type AppConfig } from '@planner/platform';
import { AhaProvider, JiraProvider, WorkdayProvider } from '../src/real-connectors.js';
import { defaultEpicId, EnterprisePlanningDatasetProvider, MockPlanningDatasetProvider } from '../src/provider.js';

describe('defaultEpicId', () => {
  it('plans the demo epic with mock data even when a real epic is configured', () => {
    expect(defaultEpicId(loadConfig({ DATA_SOURCE: 'mock', PLANNING_EPIC_ID: 'PDS-120851' }))).toBe(DEFAULT_EPIC_ID);
  });

  it('plans the configured epic with real data', () => {
    const config = { data: { source: 'real' }, planning: { epicId: 'PDS-120851' } } as AppConfig;
    expect(defaultEpicId(config)).toBe('PDS-120851');
  });
});

describe('MockPlanningDatasetProvider', () => {
  it('keeps the baseline demo as the default', async () => {
    const dataset = await new MockPlanningDatasetProvider().getDataset();

    expect(dataset.teamName).toBe('Team Phoenix');
    expect(dataset.employees).toHaveLength(4);
    expect(dataset.workItems.find((item) => item.id === 'PDS-117632')?.remainingHours).toBe(301);
  });

  it('supports the skill-crunch and degraded scenarios and rejects unknown names', async () => {
    await expect(new MockPlanningDatasetProvider('not feasible').getDataset()).resolves.toMatchObject({
      teamName: 'Team Phoenix - Skill Crunch Demo'
    });
    await expect(new MockPlanningDatasetProvider('DEGRADED').getDataset()).resolves.toMatchObject({
      teamName: 'Team Phoenix - Degraded Data Demo'
    });
    await expect(new MockPlanningDatasetProvider('nope').getDataset()).rejects.toThrow('Unknown mock scenario');
  });

  it('returns isolated copies', async () => {
    const provider = new MockPlanningDatasetProvider();
    const first = await provider.getDataset();
    first.employees.pop();

    expect((await provider.getDataset()).employees).toHaveLength(4);
  });

  it('provides an isolated enriched scenario on demand', async () => {
    const dataset = await new MockPlanningDatasetProvider('enriched').getDataset();

    expect(dataset.teamName).toContain('Enriched Demo');
    expect(dataset.employees).toHaveLength(6);
    expect(dataset.portfolioItems).toHaveLength(2);
    expect(dataset.workItems.some((item) => item.status === 'BLOCKED')).toBe(true);
    expect(dataset.workItems.some((item) => item.status === 'DONE')).toBe(true);
  });
});

describe('EnterprisePlanningDatasetProvider', () => {
  it('enriches only Jira items linked from Aha!', async () => {
    const jira = new JiraProvider({ baseUrl: 'https://jira.example.com', token: 'token', jql: 'project = APP' });
    const workday = new WorkdayProvider({
      tokenUrl: 'https://workday.example.com/token',
      reportUrl: 'https://workday.example.com/report',
      clientId: 'client',
      clientSecret: 'secret'
    });
    const aha = new AhaProvider({ baseUrl: 'https://example.aha.io', token: 'token' });

    vi.spyOn(jira, 'getWorkItems').mockResolvedValue([
      {
        id: 'APP-1',
        title: 'Linked',
        type: 'EPIC',
        priority: 'LOW',
        estimateHours: 8,
        remainingHours: 8,
        requiredSkills: [],
        targetDate: '2026-10-01',
        status: 'NOT_STARTED',
        dependencyIds: []
      },
      {
        id: 'APP-2',
        title: 'Unlinked',
        type: 'TASK',
        priority: 'LOW',
        estimateHours: 4,
        remainingHours: 4,
        requiredSkills: [],
        targetDate: '2026-10-02',
        status: 'NOT_STARTED',
        dependencyIds: []
      }
    ]);
    vi.spyOn(jira, 'getDependencies').mockResolvedValue([]);
    vi.spyOn(jira, 'getCompletedWork').mockResolvedValue([]);
    vi.spyOn(jira, 'getSprints').mockResolvedValue([]);
    vi.spyOn(workday, 'getEmployeesWithAvailability').mockResolvedValue([
      {
        id: 'worker-1',
        name: 'Taylor Smith',
        teamId: 'team-1',
        role: 'Engineer',
        skills: [],
        capacityHours: 160,
        unavailableHours: 0,
        committedHours: 0
      }
    ]);
    vi.spyOn(aha, 'getPortfolioItems').mockResolvedValue([
      {
        id: 'FEATURE-1',
        name: 'Portfolio feature',
        jiraIssueId: 'APP-1',
        priority: 'CRITICAL',
        targetDate: '2026-11-01'
      }
    ]);

    const provider = new EnterprisePlanningDatasetProvider(
      { teamId: 'team-1', teamName: 'Team One', cacheTtlMs: 300_000 },
      jira,
      workday,
      aha
    );
    const dataset = await provider.getDataset();

    expect(dataset.workItems[0]).toEqual(expect.objectContaining({ priority: 'CRITICAL', targetDate: '2026-11-01' }));
    expect(dataset.workItems[1]).toEqual(expect.objectContaining({ priority: 'LOW', targetDate: '2026-10-02' }));
    expect(dataset.asOfDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(dataset.sourceTimestamps?.jira).toBeDefined();
    expect(dataset.sourceTimestamps?.workday).toBeDefined();
    expect(dataset.sourceTimestamps?.aha).toBeDefined();
  });
});
