import type { Employee, PlanningDataset } from '@planner/domain';
import { createHybridMockPlanningDataset, mockPlanningDatasets, type MockScenarioName } from '@planner/fixtures';
import { DEFAULT_EPIC_ID, withHistorySkillEvidence } from '@planner/planning';
import { loadConfig, type AppConfig } from '@planner/platform';
import { AhaProvider, GraphMeetingLoadProvider, JiraProvider, WorkdayProvider } from './real-connectors.js';

export interface PlanningDatasetProvider {
  getDataset(): Promise<PlanningDataset>;
  listAvailableEmployees?(): Promise<Employee[]>;
}

/** The epic every channel plans: PLANNING_EPIC_ID with real data; mock data always uses its demo epic. */
export function defaultEpicId(config: AppConfig = loadConfig()): string {
  return config.data.source === 'real' || config.data.source === 'hybrid'
    ? (config.planning.epicId ?? DEFAULT_EPIC_ID)
    : DEFAULT_EPIC_ID;
}

export class MockPlanningDatasetProvider implements PlanningDatasetProvider {
  constructor(private readonly scenario = 'baseline') {}

  async listAvailableEmployees(): Promise<Employee[]> {
    const directory = Object.values(mockPlanningDatasets).flatMap((dataset) => dataset.employees);
    directory.push({
      id: 'resource-e',
      name: 'Resource E',
      teamId: 'atlas',
      role: 'Mobile Engineer',
      fte: 1,
      location: 'India',
      timeZone: 'Asia/Kolkata',
      recurringOverheadHoursPerDay: 1,
      leavePeriods: [],
      skills: [
        { name: 'React Native', level: 'ADVANCED', yearsExperience: 5, source: 'WORKDAY' },
        { name: 'TypeScript', level: 'ADVANCED', yearsExperience: 6, source: 'WORKDAY' }
      ]
    });
    return structuredClone(directory);
  }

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

type SourceHealth = NonNullable<PlanningDataset['sourceHealth']>;

const reason = (result: PromiseSettledResult<unknown>) =>
  result.status === 'rejected' ? (result.reason instanceof Error ? result.reason.message : String(result.reason)) : '';

function valueOr<T>(result: PromiseSettledResult<T>, fallback: T): T {
  return result.status === 'fulfilled' ? result.value : fallback;
}

export interface EnterpriseProviderConfig {
  teamId: string;
  teamName: string;
  currentSprintName?: string;
  planningWindow?: PlanningDataset['planningWindow'];
  cacheTtlMs: number;
}

export class HybridPlanningDatasetProvider implements PlanningDatasetProvider {
  private cached?: { expiresAt: number; dataset: PlanningDataset };

  constructor(
    private readonly config: EnterpriseProviderConfig,
    private readonly jira: JiraProvider,
    private readonly mockScenario = 'baseline'
  ) {}

  async listAvailableEmployees(): Promise<Employee[]> {
    const dataset = await this.getDataset();
    return structuredClone(dataset.employees);
  }

  async getDataset(): Promise<PlanningDataset> {
    if (this.cached && this.cached.expiresAt > Date.now()) return structuredClone(this.cached.dataset);
    const refreshedAt = new Date().toISOString();
    const [work, dependencies, completed, sprints] = await Promise.all([
      this.jira.getWorkItems(),
      this.jira.getDependencies(),
      this.jira.getCompletedWork(),
      this.jira.getSprints()
    ]);

    const asOfDate = refreshedAt.slice(0, 10);
    const dataset = createHybridMockPlanningDataset({
      teamId: this.config.teamId,
      teamName: this.config.teamName,
      workItems: work,
      dependencies,
      history: completed,
      sprints,
      planningWindow: this.config.planningWindow,
      asOfDate,
      mockScenario: this.mockScenario
    });
    dataset.currentSprintName =
      this.config.currentSprintName ?? sprints.find((sprint) => sprint.state === 'ACTIVE')?.name ?? dataset.currentSprintName;
    dataset.sourceTimestamps = { jira: refreshedAt, mock: `${asOfDate}T09:00:00Z` };
    const enriched = withHistorySkillEvidence(dataset);
    this.cached = { expiresAt: Date.now() + this.config.cacheTtlMs, dataset: enriched };
    return structuredClone(enriched);
  }
}

/** Every source is fetched independently; a failing source is reported in sourceHealth instead of failing the dataset. */
export class EnterprisePlanningDatasetProvider implements PlanningDatasetProvider {
  private cached?: { expiresAt: number; dataset: PlanningDataset };

  constructor(
    private readonly config: EnterpriseProviderConfig,
    private readonly jira: JiraProvider,
    private readonly workday: WorkdayProvider,
    private readonly aha?: AhaProvider,
    private readonly meetingLoad?: GraphMeetingLoadProvider
  ) {}

  async listAvailableEmployees(): Promise<Employee[]> {
    return structuredClone(await this.workday.getEmployeesWithAvailability());
  }

  async getDataset(): Promise<PlanningDataset> {
    if (this.cached && this.cached.expiresAt > Date.now()) return structuredClone(this.cached.dataset);
    const refreshedAt = new Date().toISOString();
    const health: SourceHealth = {};

    const [work, dependencies, completed, sprints, people, portfolio] = await Promise.allSettled([
      this.jira.getWorkItems(),
      this.jira.getDependencies(),
      this.jira.getCompletedWork(),
      this.jira.getSprints(),
      this.workday.getEmployeesWithAvailability(),
      this.aha?.getPortfolioItems() ?? Promise.resolve([])
    ]);

    if (work.status === 'rejected') health.jira = { status: 'DOWN', message: reason(work), checkedAt: refreshedAt };
    else if (dependencies.status === 'rejected' || sprints.status === 'rejected' || completed.status === 'rejected') {
      health.jira = {
        status: 'DEGRADED',
        message: reason(dependencies) || reason(sprints) || reason(completed),
        checkedAt: refreshedAt
      };
    } else if (!work.value.length) {
      health.jira = {
        status: 'DEGRADED',
        message: 'the configured JQL query returned no work items',
        checkedAt: refreshedAt
      };
    } else health.jira = { status: 'OK', checkedAt: refreshedAt };

    const employees = valueOr(people, [] as Employee[]).filter((employee) => employee.teamId === this.config.teamId);
    if (people.status === 'rejected')
      health.workday = { status: 'DOWN', message: reason(people), checkedAt: refreshedAt };
    else if (!employees.length) {
      health.workday = {
        status: 'DOWN',
        message: `no employees found for team ${this.config.teamId}`,
        checkedAt: refreshedAt
      };
    } else health.workday = { status: 'OK', checkedAt: refreshedAt };

    if (this.aha) {
      health.aha =
        portfolio.status === 'rejected'
          ? {
              status: 'DEGRADED',
              message: `portfolio priorities not applied: ${reason(portfolio)}`,
              checkedAt: refreshedAt
            }
          : { status: 'OK', checkedAt: refreshedAt };
    }

    // Jira identifies people by account id; map them to Workday ids through the crosswalk when available.
    const byJiraId = new Map(
      employees.flatMap((employee) => (employee.externalIds?.jira ? [[employee.externalIds.jira, employee.id]] : []))
    );
    const portfolioItems = valueOr(portfolio, []);
    const portfolioByJiraId = new Map(
      portfolioItems.flatMap((item) => (item.jiraIssueId ? [[item.jiraIssueId.toUpperCase(), item] as const] : []))
    );
    const workItems = valueOr(work, []).map((item) => {
      const linked = portfolioByJiraId.get(item.id.toUpperCase());
      const assignedEmployeeId = item.assignedEmployeeId
        ? (byJiraId.get(item.assignedEmployeeId) ?? item.assignedEmployeeId)
        : undefined;
      return {
        ...item,
        assignedEmployeeId,
        ...(linked
          ? { priority: linked.priority ?? item.priority, targetDate: linked.targetDate ?? item.targetDate }
          : {})
      };
    });
    const history = valueOr(completed, []).map((record) => ({
      ...record,
      assignedEmployeeId: record.assignedEmployeeId
        ? (byJiraId.get(record.assignedEmployeeId) ?? record.assignedEmployeeId)
        : undefined
    }));

    let teamMeetingLoadHoursPerDay: number | undefined;
    const emails = employees.flatMap((employee) => (employee.externalIds?.email ? [employee.externalIds.email] : []));
    if (this.meetingLoad && this.config.planningWindow && emails.length) {
      try {
        const load = await this.meetingLoad.getTeamMeetingLoad(
          emails,
          this.config.planningWindow.startDate,
          this.config.planningWindow.endDate
        );
        teamMeetingLoadHoursPerDay = load.workingDaysSampled ? load.averageMeetingHoursPerDay : undefined;
        health.graph = { status: 'OK', checkedAt: refreshedAt };
      } catch (error) {
        health.graph = {
          status: 'DEGRADED',
          message: `meeting load not applied: ${error instanceof Error ? error.message : String(error)}`,
          checkedAt: refreshedAt
        };
      }
    }

    const dataset: PlanningDataset = {
      teamId: this.config.teamId,
      teamName: this.config.teamName,
      currentSprintName:
        this.config.currentSprintName ?? valueOr(sprints, []).find((sprint) => sprint.state === 'ACTIVE')?.name,
      asOfDate: refreshedAt.slice(0, 10),
      planningWindow: this.config.planningWindow,
      sourceTimestamps: {
        ...(work.status === 'fulfilled' ? { jira: refreshedAt } : {}),
        ...(people.status === 'fulfilled' ? { workday: refreshedAt } : {}),
        ...(this.aha && portfolio.status === 'fulfilled' ? { aha: refreshedAt } : {}),
        ...(health.graph?.status === 'OK' ? { graph: refreshedAt } : {})
      },
      sprints: valueOr(sprints, []),
      history,
      employees,
      workItems,
      dependencies: valueOr(dependencies, []),
      portfolioItems,
      leaveScheduleAvailable: this.workday.providesLeaveSchedule,
      ...(teamMeetingLoadHoursPerDay !== undefined ? { teamMeetingLoadHoursPerDay } : {}),
      sourceHealth: health,
      dataSource: 'REAL'
    };
    const enriched = withHistorySkillEvidence(dataset);
    this.cached = { expiresAt: Date.now() + this.config.cacheTtlMs, dataset: enriched };
    return structuredClone(enriched);
  }
}

export function createPlanningDatasetProvider(env: NodeJS.ProcessEnv = process.env): PlanningDatasetProvider {
  const config = loadConfig(env);
  if (config.data.source === 'mock') return new MockPlanningDatasetProvider(config.data.mockScenario);

  const { jira: jiraConfig, workday: workdayConfig, planning, http } = config;
  if (!jiraConfig || !planning.teamId || !planning.teamName || !planning.epicId) {
    throw new Error('Jira data mode requires Jira and planning team settings.');
  }
  if (config.data.source === 'real' && !workdayConfig) {
    throw new Error('Real data mode requires Workday and planning team settings.');
  }
  const common = { userAgent: http.userAgent, timeoutMs: http.timeoutMs };

  const jira = new JiraProvider({
    ...common,
    baseUrl: jiraConfig.baseUrl,
    token: jiraConfig.token,
    email: jiraConfig.email,
    jql: jiraConfig.jql ?? `key = "${planning.epicId}" OR parent = "${planning.epicId}"`,
    requiredSkillsField: jiraConfig.requiredSkillsField,
    targetDateField: jiraConfig.targetDateField,
    sprintField: jiraConfig.sprintField,
    carryOverField: jiraConfig.carryOverField,
    storyPointsField: jiraConfig.storyPointsField,
    boardId: jiraConfig.boardId
  });
  if (config.data.source === 'hybrid') {
    return new HybridPlanningDatasetProvider(
      {
        teamId: planning.teamId,
        teamName: planning.teamName,
        currentSprintName: jiraConfig.currentSprintName,
        planningWindow: planning.window,
        cacheTtlMs: config.data.cacheTtlSeconds * 1000
      },
      jira,
      config.data.mockScenario
    );
  }

  if (!workdayConfig) throw new Error('Real data mode requires Workday configuration.');
  const workday = new WorkdayProvider({ ...common, ...workdayConfig });
  const aha = config.aha
    ? new AhaProvider({ ...common, ...config.aha, apiVersion: config.flags.ahaV3 ? 'v3' : 'v1' })
    : undefined;
  const meetingLoad =
    config.flags.meetingLoad && config.graph
      ? new GraphMeetingLoadProvider({ ...config.graph, hoursPerWorkday: planning.window?.hoursPerWorkday })
      : undefined;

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
    aha,
    meetingLoad
  );
}
