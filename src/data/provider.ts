import type { PlanningDataset } from '../domain/types.js';
import { AhaProvider, JiraProvider, WorkdayProvider } from '../connectors/real-connectors.js';
import { enrichedMockPlanningDataset, mockPlanningDataset } from './mock-data.js';

export interface PlanningDatasetProvider {
  getDataset(): Promise<PlanningDataset>;
}

export class MockPlanningDatasetProvider implements PlanningDatasetProvider {
  constructor(private readonly scenario = 'baseline') {}

  async getDataset(): Promise<PlanningDataset> {
    const dataset = this.scenario.toLowerCase() === 'enriched'
      ? enrichedMockPlanningDataset
      : mockPlanningDataset;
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
    const portfolioByJiraId = new Map(portfolioItems
      .filter((item) => item.jiraIssueId)
      .map((item) => [item.jiraIssueId!.toUpperCase(), item]));
    const workItems = jiraWorkItems.map((item) => {
      const portfolioItem = portfolioByJiraId.get(item.id.toUpperCase());
      return portfolioItem ? {
        ...item,
        priority: portfolioItem.priority ?? item.priority,
        targetDate: portfolioItem.targetDate ?? item.targetDate
      } : item;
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
  if (env.DATA_SOURCE?.toLowerCase() !== 'real') return new MockPlanningDatasetProvider(env.MOCK_SCENARIO);

  const epicId = required(env, 'PLANNING_EPIC_ID');
  const jira = new JiraProvider({
    baseUrl: required(env, 'JIRA_BASE_URL'),
    token: required(env, 'JIRA_API_TOKEN'),
    email: env.JIRA_EMAIL,
    jql: env.JIRA_JQL?.trim() || `key = "${epicId}" OR parent = "${epicId}"`,
    requiredSkillsField: env.JIRA_REQUIRED_SKILLS_FIELD,
    targetDateField: env.JIRA_TARGET_DATE_FIELD,
    sprintField: env.JIRA_SPRINT_FIELD,
    carryOverField: env.JIRA_CARRY_OVER_FIELD
  });
  const workday = new WorkdayProvider({
    tokenUrl: required(env, 'WORKDAY_TOKEN_URL'),
    reportUrl: required(env, 'WORKDAY_REPORT_URL'),
    clientId: required(env, 'WORKDAY_CLIENT_ID'),
    clientSecret: required(env, 'WORKDAY_CLIENT_SECRET'),
    defaultCapacityHours: optionalNumber(env.WORKDAY_DEFAULT_CAPACITY_HOURS, 160)
  });
  const aha = env.AHA_ENABLED?.toLowerCase() === 'true' ? new AhaProvider({
    baseUrl: required(env, 'AHA_BASE_URL'),
    token: required(env, 'AHA_API_TOKEN'),
    jiraIntegrationField: env.AHA_JIRA_INTEGRATION_FIELD,
    priorityCustomField: env.AHA_PRIORITY_CUSTOM_FIELD,
    query: env.AHA_FEATURE_QUERY
  }) : undefined;

  return new EnterprisePlanningDatasetProvider({
    teamId: required(env, 'PLANNING_TEAM_ID'),
    teamName: required(env, 'PLANNING_TEAM_NAME'),
    currentSprintName: env.JIRA_CURRENT_SPRINT_NAME?.trim() || undefined,
    planningWindow: optionalPlanningWindow(env),
    cacheTtlMs: optionalNumber(env.DATA_CACHE_TTL_SECONDS, 300) * 1000
  }, jira, workday, aha);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required when DATA_SOURCE=real.`);
  return value;
}

function optionalNumber(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Invalid numeric configuration value: ${value}.`);
  return parsed;
}

function optionalPlanningWindow(env: NodeJS.ProcessEnv): PlanningDataset['planningWindow'] {
  const startDate = env.PLANNING_WINDOW_START_DATE?.trim();
  const endDate = env.PLANNING_WINDOW_END_DATE?.trim();
  if (!startDate && !endDate) return undefined;
  if (!startDate || !endDate) {
    throw new Error('PLANNING_WINDOW_START_DATE and PLANNING_WINDOW_END_DATE must be configured together.');
  }

  const granularity = env.PLANNING_CAPACITY_GRANULARITY?.trim().toUpperCase() ?? 'AGGREGATE';
  if (granularity !== 'AGGREGATE' && granularity !== 'DAILY' && granularity !== 'WEEKLY') {
    throw new Error(`Invalid PLANNING_CAPACITY_GRANULARITY: ${granularity}.`);
  }

  return {
    startDate,
    endDate,
    hoursPerWorkday: optionalNumber(env.PLANNING_HOURS_PER_WORKDAY, 8),
    workdaysPerWeek: optionalNumber(env.PLANNING_WORKDAYS_PER_WEEK, 5),
    capacityGranularity: granularity
  };
}