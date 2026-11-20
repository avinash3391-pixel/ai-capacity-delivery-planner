import type { PlanningDataset } from '@planner/domain';
import { mockPlanningDatasets, type MockScenarioName } from '@planner/fixtures';
import { loadConfig } from '@planner/platform';
import { AhaProvider, JiraProvider, WorkdayProvider } from './real-connectors.js';

export interface PlanningDatasetProvider {
  getDataset(): Promise<PlanningDataset>;
}

export class MockPlanningDatasetProvider implements PlanningDatasetProvider {
  constructor(private readonly scenario = 'baseline') {}

  async getDataset(): Promise<PlanningDataset> {
    const scenario = this.scenario.trim().toLowerCase().replace(/[ _]+/g, '-') as MockScenarioName;
    const dataset = mockPlanningDatasets[scenario];
    if (!dataset) {
      const supported = Object.keys(mockPlanningDatasets).join(', ');
      throw new Error(`Unknown mock scenario "${this.scenario}". Supported scenarios: ${supported}.`);
    }
    return structuredClone(dataset);
  }
}

export class EnterprisePlanningDatasetProvider implements PlanningDatasetProvider {
  private cached?: { expiresAt: number; dataset: PlanningDataset };

  constructor(
    private readonly config: {
      teamId: string;
      teamName: string;
      currentSprintName?: string;
      planningWindow?: PlanningDataset['planningWindow'];
      cacheTtlMs: number;
    },
    private readonly jira: JiraProvider,
    private readonly workday: WorkdayProvider,
    private readonly aha?: AhaProvider
  ) {}

  async getDataset(): Promise<PlanningDataset> {
    if (this.cached && this.cached.expiresAt > Date.now()) return structuredClone(this.cached.dataset);

    const [jiraWorkItems, dependencies, allEmployees, portfolioItems] = await Promise.all([
      this.jira.getWorkItems(),
      this.jira.getDependencies(),
      this.workday.getEmployeesWithAvailability(),
      this.aha?.getPortfolioItems() ?? Promise.resolve([])
    ]);
    const portfolioByJiraId = new Map(
      portfolioItems.flatMap((item) => (item.jiraIssueId ? [[item.jiraIssueId.toUpperCase(), item] as const] : []))
    );
    const workItems = jiraWorkItems.map((item) => {
      const portfolioItem = portfolioByJiraId.get(item.id.toUpperCase());
      return portfolioItem
        ? {
            ...item,
            priority: portfolioItem.priority ?? item.priority,
            targetDate: portfolioItem.targetDate ?? item.targetDate
          }
        : item;
    });
    const employees = allEmployees.filter((employee) => employee.teamId === this.config.teamId);
    if (!employees.length) throw new Error(`Workday returned no employees for team ${this.config.teamId}.`);
    if (!workItems.length) throw new Error('Jira returned no work items for the configured JQL query.');

    const refreshedAt = new Date().toISOString();
    const dataset: PlanningDataset = {
      teamId: this.config.teamId,
      teamName: this.config.teamName,
      currentSprintName: this.config.currentSprintName,
      asOfDate: refreshedAt.slice(0, 10),
      planningWindow: this.config.planningWindow,
      sourceTimestamps: {
        jira: refreshedAt,
        workday: refreshedAt,
        ...(this.aha ? { aha: refreshedAt } : {})
      },
      employees,
      workItems,
      dependencies,
      portfolioItems,
      leaveScheduleAvailable: false,
      dataSource: 'REAL' as const
    };
    this.cached = { expiresAt: Date.now() + this.config.cacheTtlMs, dataset };
    return structuredClone(dataset);
  }
}

export function createPlanningDatasetProvider(env: NodeJS.ProcessEnv = process.env): PlanningDatasetProvider {
  const config = loadConfig(env);
  if (config.data.source !== 'real') return new MockPlanningDatasetProvider(config.data.mockScenario);

  const { jira: jiraConfig, workday: workdayConfig, planning } = config;
  if (!jiraConfig || !workdayConfig || !planning.teamId || !planning.teamName || !planning.epicId) {
    throw new Error('Real data mode requires Jira, Workday, and planning team settings.');
  }

  const jira = new JiraProvider({
    baseUrl: jiraConfig.baseUrl,
    token: jiraConfig.token,
    email: jiraConfig.email,
    jql: jiraConfig.jql ?? `key = "${planning.epicId}" OR parent = "${planning.epicId}"`,
    requiredSkillsField: jiraConfig.requiredSkillsField,
    targetDateField: jiraConfig.targetDateField,
    sprintField: jiraConfig.sprintField,
    carryOverField: jiraConfig.carryOverField
  });
  const workday = new WorkdayProvider(workdayConfig);
  const aha = config.aha ? new AhaProvider(config.aha) : undefined;

  return new EnterprisePlanningDatasetProvider(
    {
      teamId: planning.teamId,
      teamName: planning.teamName,
      currentSprintName: jiraConfig.currentSprintName,
      planningWindow: planning.window,
      cacheTtlMs: config.data.cacheTtlSeconds * 1000
    },
    jira,
    workday,
    aha
  );
}
