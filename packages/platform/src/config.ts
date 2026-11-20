import { z } from 'zod';
import type { FeatureFlags } from './flags.js';

const text = z.string().trim().min(1);
const flag = (defaultValue: boolean) => z.stringbool().default(defaultValue);
const lowerEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .trim()
    .transform((value) => value.toLowerCase())
    .pipe(z.enum(values));
const upperEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(z.enum(values));

export const environmentSchema = z
  .object({
    NODE_ENV: lowerEnum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3978),
    TEAMS_SKIP_AUTH: flag(false),
    LOG_LEVEL: lowerEnum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATA_SOURCE: lowerEnum(['mock', 'real']).default('mock'),
    MOCK_SCENARIO: text.default('baseline'),
    DATA_CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(300),

    PLANNING_TEAM_ID: text.optional(),
    PLANNING_TEAM_NAME: text.optional(),
    PLANNING_EPIC_ID: text.optional(),
    PLANNING_WINDOW_START_DATE: z.iso.date().optional(),
    PLANNING_WINDOW_END_DATE: z.iso.date().optional(),
    PLANNING_HOURS_PER_WORKDAY: z.coerce.number().positive().max(24).default(8),
    PLANNING_WORKDAYS_PER_WEEK: z.coerce.number().int().min(1).max(7).default(5),
    PLANNING_CAPACITY_GRANULARITY: upperEnum(['AGGREGATE', 'DAILY', 'WEEKLY']).default('AGGREGATE'),

    JIRA_BASE_URL: z.url().optional(),
    JIRA_EMAIL: text.optional(),
    JIRA_API_TOKEN: text.optional(),
    JIRA_JQL: text.optional(),
    JIRA_REQUIRED_SKILLS_FIELD: text.optional(),
    JIRA_TARGET_DATE_FIELD: text.optional(),
    JIRA_SPRINT_FIELD: text.optional(),
    JIRA_CARRY_OVER_FIELD: text.optional(),
    JIRA_CURRENT_SPRINT_NAME: text.optional(),
    JIRA_STORY_POINTS_FIELD: text.optional(),
    JIRA_BOARD_ID: text.optional(),
    JIRA_WEBHOOK_SECRET: text.optional(),

    WORKDAY_TOKEN_URL: z.url().optional(),
    WORKDAY_REPORT_URL: z.url().optional(),
    WORKDAY_CLIENT_ID: text.optional(),
    WORKDAY_CLIENT_SECRET: text.optional(),
    WORKDAY_DEFAULT_CAPACITY_HOURS: z.coerce.number().nonnegative().default(160),
    WORKDAY_ABSENCE_REPORT_URL: z.url().optional(),
    WORKDAY_CAPACITY_MODE: lowerEnum(['aggregate', 'calendar']).default('aggregate'),

    GRAPH_TENANT_ID: text.optional(),
    GRAPH_CLIENT_ID: text.optional(),
    GRAPH_CLIENT_SECRET: text.optional(),
    SYNC_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(900),
    SYNC_WORKER_PORT: z.coerce.number().int().min(1).max(65_535).default(8081),

    AHA_ENABLED: flag(false),
    AHA_BASE_URL: z.url().optional(),
    AHA_API_TOKEN: text.optional(),
    AHA_JIRA_INTEGRATION_FIELD: text.optional(),
    AHA_PRIORITY_CUSTOM_FIELD: text.optional(),
    AHA_FEATURE_QUERY: text.optional(),

    HTTP_USER_AGENT: text.default('ai-capacity-delivery-planner'),
    HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
    FORECAST_SERVICE_URL: z.url().optional(),

    DATA_STORE: lowerEnum(['memory', 'postgres']).default('memory'),
    DATABASE_URL: text.optional(),
    REDIS_URL: text.optional(),
    SERVICEBUS_CONNECTION_STRING: text.optional(),
    SERVICEBUS_NAMESPACE: text.optional(),
    BLOB_CONNECTION_STRING: text.optional(),
    BLOB_ACCOUNT_URL: z.url().optional(),

    LLM_ENABLED: flag(false),
    FEATURE_WRITE_BACK: flag(false),
    FEATURE_MEETING_LOAD: flag(false),
    FEATURE_KNOWLEDGE: flag(false),
    FEATURE_FORECAST_SERVICE: flag(false),
    FEATURE_AHA_V3: flag(true),
    FEATURE_PROACTIVE_ALERTS: flag(false)
  })
  .superRefine((env, context) => {
    const requireKeys = (keys: (keyof typeof env)[], reason: string) => {
      for (const key of keys) {
        if (env[key] === undefined) {
          context.addIssue({ code: 'custom', path: [key], message: `${key} is required when ${reason}.` });
        }
      }
    };

    if (env.DATA_SOURCE === 'real') {
      requireKeys(
        [
          'PLANNING_TEAM_ID',
          'PLANNING_TEAM_NAME',
          'PLANNING_EPIC_ID',
          'JIRA_BASE_URL',
          'JIRA_API_TOKEN',
          'WORKDAY_TOKEN_URL',
          'WORKDAY_REPORT_URL',
          'WORKDAY_CLIENT_ID',
          'WORKDAY_CLIENT_SECRET'
        ],
        'DATA_SOURCE=real'
      );
      if (env.AHA_ENABLED) requireKeys(['AHA_BASE_URL', 'AHA_API_TOKEN'], 'AHA_ENABLED=true');
    }
    if (env.FEATURE_FORECAST_SERVICE) requireKeys(['FORECAST_SERVICE_URL'], 'FEATURE_FORECAST_SERVICE=true');
    if (env.DATA_STORE === 'postgres') requireKeys(['DATABASE_URL'], 'DATA_STORE=postgres');
    if (env.FEATURE_MEETING_LOAD) requireKeys(['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID'], 'FEATURE_MEETING_LOAD=true');

    const start = env.PLANNING_WINDOW_START_DATE;
    const end = env.PLANNING_WINDOW_END_DATE;
    if ((start === undefined) !== (end === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['PLANNING_WINDOW_START_DATE'],
        message: 'PLANNING_WINDOW_START_DATE and PLANNING_WINDOW_END_DATE must be configured together.'
      });
    } else if (start && end && start > end) {
      context.addIssue({
        code: 'custom',
        path: ['PLANNING_WINDOW_END_DATE'],
        message: 'PLANNING_WINDOW_END_DATE must not be earlier than PLANNING_WINDOW_START_DATE.'
      });
    }
  });

export type EnvironmentSettings = z.infer<typeof environmentSchema>;

export interface PlanningWindowConfig {
  startDate: string;
  endDate: string;
  hoursPerWorkday: number;
  workdaysPerWeek: number;
  capacityGranularity: 'AGGREGATE' | 'DAILY' | 'WEEKLY';
}

export interface JiraConfig {
  baseUrl: string;
  token: string;
  email?: string;
  jql?: string;
  requiredSkillsField?: string;
  targetDateField?: string;
  sprintField?: string;
  carryOverField?: string;
  currentSprintName?: string;
  storyPointsField?: string;
  boardId?: string;
  webhookSecret?: string;
}

export interface WorkdayConfig {
  tokenUrl: string;
  reportUrl: string;
  clientId: string;
  clientSecret: string;
  defaultCapacityHours: number;
  absenceReportUrl?: string;
  capacityMode: 'aggregate' | 'calendar';
}

export interface AhaConfig {
  baseUrl: string;
  token: string;
  jiraIntegrationField?: string;
  priorityCustomField?: string;
  query?: string;
}

export interface AppConfig {
  nodeEnv: EnvironmentSettings['NODE_ENV'];
  port: number;
  teamsSkipAuth: boolean;
  logLevel: EnvironmentSettings['LOG_LEVEL'];
  data: { source: 'mock' | 'real'; mockScenario: string; cacheTtlSeconds: number };
  planning: { teamId?: string; teamName?: string; epicId?: string; window?: PlanningWindowConfig };
  http: { userAgent: string; timeoutMs: number };
  jira?: JiraConfig;
  workday?: WorkdayConfig;
  aha?: AhaConfig;
  forecastService?: { baseUrl: string };
  graph?: { tenantId: string; clientId: string; clientSecret?: string };
  sync: { intervalSeconds: number; port: number };
  store: StoreConfig;
  flags: FeatureFlags;
}

export type StoreConfig =
  | { kind: 'memory' }
  | {
      kind: 'postgres';
      databaseUrl: string;
      redisUrl?: string;
      serviceBusConnectionString?: string;
      serviceBusNamespace?: string;
      blobConnectionString?: string;
      blobAccountUrl?: string;
    };

export class ConfigurationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `- ${issue}`).join('\n')}`);
    this.name = 'ConfigurationError';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const populated = Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== ''
    )
  );
  const result = environmentSchema.safeParse(populated);
  if (!result.success) {
    throw new ConfigurationError(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`)
    );
  }
  return toAppConfig(result.data);
}

function toAppConfig(env: EnvironmentSettings): AppConfig {
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    teamsSkipAuth: env.TEAMS_SKIP_AUTH,
    logLevel: env.LOG_LEVEL,
    data: { source: env.DATA_SOURCE, mockScenario: env.MOCK_SCENARIO, cacheTtlSeconds: env.DATA_CACHE_TTL_SECONDS },
    planning: {
      teamId: env.PLANNING_TEAM_ID,
      teamName: env.PLANNING_TEAM_NAME,
      epicId: env.PLANNING_EPIC_ID,
      window:
        env.PLANNING_WINDOW_START_DATE && env.PLANNING_WINDOW_END_DATE
          ? {
              startDate: env.PLANNING_WINDOW_START_DATE,
              endDate: env.PLANNING_WINDOW_END_DATE,
              hoursPerWorkday: env.PLANNING_HOURS_PER_WORKDAY,
              workdaysPerWeek: env.PLANNING_WORKDAYS_PER_WEEK,
              capacityGranularity: env.PLANNING_CAPACITY_GRANULARITY
            }
          : undefined
    },
    http: { userAgent: env.HTTP_USER_AGENT, timeoutMs: env.HTTP_TIMEOUT_MS },
    jira:
      env.JIRA_BASE_URL && env.JIRA_API_TOKEN
        ? {
            baseUrl: env.JIRA_BASE_URL,
            token: env.JIRA_API_TOKEN,
            email: env.JIRA_EMAIL,
            jql: env.JIRA_JQL,
            requiredSkillsField: env.JIRA_REQUIRED_SKILLS_FIELD,
            targetDateField: env.JIRA_TARGET_DATE_FIELD,
            sprintField: env.JIRA_SPRINT_FIELD,
            carryOverField: env.JIRA_CARRY_OVER_FIELD,
            currentSprintName: env.JIRA_CURRENT_SPRINT_NAME,
            storyPointsField: env.JIRA_STORY_POINTS_FIELD,
            boardId: env.JIRA_BOARD_ID,
            webhookSecret: env.JIRA_WEBHOOK_SECRET
          }
        : undefined,
    workday:
      env.WORKDAY_TOKEN_URL && env.WORKDAY_REPORT_URL && env.WORKDAY_CLIENT_ID && env.WORKDAY_CLIENT_SECRET
        ? {
            tokenUrl: env.WORKDAY_TOKEN_URL,
            reportUrl: env.WORKDAY_REPORT_URL,
            clientId: env.WORKDAY_CLIENT_ID,
            clientSecret: env.WORKDAY_CLIENT_SECRET,
            defaultCapacityHours: env.WORKDAY_DEFAULT_CAPACITY_HOURS,
            absenceReportUrl: env.WORKDAY_ABSENCE_REPORT_URL,
            capacityMode: env.WORKDAY_CAPACITY_MODE
          }
        : undefined,
    aha:
      env.AHA_ENABLED && env.AHA_BASE_URL && env.AHA_API_TOKEN
        ? {
            baseUrl: env.AHA_BASE_URL,
            token: env.AHA_API_TOKEN,
            jiraIntegrationField: env.AHA_JIRA_INTEGRATION_FIELD,
            priorityCustomField: env.AHA_PRIORITY_CUSTOM_FIELD,
            query: env.AHA_FEATURE_QUERY
          }
        : undefined,
    forecastService:
      env.FEATURE_FORECAST_SERVICE && env.FORECAST_SERVICE_URL ? { baseUrl: env.FORECAST_SERVICE_URL } : undefined,
    graph:
      env.GRAPH_TENANT_ID && env.GRAPH_CLIENT_ID
        ? { tenantId: env.GRAPH_TENANT_ID, clientId: env.GRAPH_CLIENT_ID, clientSecret: env.GRAPH_CLIENT_SECRET }
        : undefined,
    sync: { intervalSeconds: env.SYNC_INTERVAL_SECONDS, port: env.SYNC_WORKER_PORT },
    store:
      env.DATA_STORE === 'postgres' && env.DATABASE_URL
        ? {
            kind: 'postgres',
            databaseUrl: env.DATABASE_URL,
            redisUrl: env.REDIS_URL,
            serviceBusConnectionString: env.SERVICEBUS_CONNECTION_STRING,
            serviceBusNamespace: env.SERVICEBUS_NAMESPACE,
            blobConnectionString: env.BLOB_CONNECTION_STRING,
            blobAccountUrl: env.BLOB_ACCOUNT_URL
          }
        : { kind: 'memory' },
    flags: {
      llm: env.LLM_ENABLED,
      writeBack: env.FEATURE_WRITE_BACK,
      meetingLoad: env.FEATURE_MEETING_LOAD,
      knowledge: env.FEATURE_KNOWLEDGE,
      forecastService: env.FEATURE_FORECAST_SERVICE,
      ahaV3: env.FEATURE_AHA_V3,
      proactiveAlerts: env.FEATURE_PROACTIVE_ALERTS
    }
  };
}
