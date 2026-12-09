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

    DATA_SOURCE: lowerEnum(['mock', 'real', 'hybrid']).default('mock'),
    MOCK_SCENARIO: text.default('baseline'),
    DEMO_AS_OF_DATE: z.string().trim().pipe(z.iso.date()).optional(),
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
    DATABASE_AUTH: lowerEnum(['password', 'entra']).default('password'),
    DATABASE_APP_ROLES: text
      .regex(/^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$/, 'DATABASE_APP_ROLES must be comma-separated identity names.')
      .optional(),
    REDIS_URL: text.optional(),
    SERVICEBUS_CONNECTION_STRING: text.optional(),
    SERVICEBUS_NAMESPACE: text.optional(),
    BLOB_CONNECTION_STRING: text.optional(),
    BLOB_ACCOUNT_URL: z.url().optional(),

    LLM_ENABLED: flag(false),
    LLM_PROVIDER: lowerEnum(['azure-foundry', 'openai', 'openai-compatible']).default('azure-foundry'),
    LLM_ENDPOINT: z.url().optional(),
    LLM_API_KEY: text.optional(),
    LLM_API_VERSION: text.default('2024-10-21'),
    LLM_ROUTER_MODEL: text.optional(),
    LLM_SPECIALIST_MODEL: text.optional(),
    LLM_REASONING_MODEL: text.optional(),
    LLM_FALLBACK_MODEL: text.optional(),
    LLM_EMBEDDING_MODEL: text.default('text-embedding-3-large'),
    LLM_EMBEDDING_DIMENSIONS: z.coerce.number().int().min(256).max(2000).default(1536),
    LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
    LLM_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(2_000_000),
    CONTENT_SAFETY_ENDPOINT: z.url().optional(),
    CONTENT_SAFETY_KEY: text.optional(),
    MCP_SERVERS: text.optional(),

    KNOWLEDGE_INDEX: lowerEnum(['memory', 'postgres', 'azure-search']).default('memory'),
    KNOWLEDGE_DOCS_DIR: text.optional(),
    AZURE_SEARCH_ENDPOINT: z.url().optional(),
    AZURE_SEARCH_KEY: text.optional(),
    AZURE_SEARCH_INDEX: text.default('planner-knowledge'),
    CONFLUENCE_BASE_URL: z.url().optional(),
    CONFLUENCE_EMAIL: text.optional(),
    CONFLUENCE_API_TOKEN: text.optional(),
    CONFLUENCE_SPACE_IDS: text.optional(),
    SHAREPOINT_DRIVE_ID: text.optional(),

    API_PORT: z.coerce.number().int().min(1).max(65_535).default(8090),
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(120),
    API_AUTH_MODE: lowerEnum(['entra', 'dev']).default('dev'),
    ENTRA_TENANT_ID: text.optional(),
    ENTRA_API_AUDIENCE: text.optional(),
    /** JSON map of Entra group IDs to Relay team IDs for least-privilege multi-team access. */
    ENTRA_GROUP_TEAM_MAP: text.optional(),
    API_ALLOWED_ORIGINS: text.optional(),
    API_PUBLIC_URL: z.url().optional(),
    MCP_PORT: z.coerce.number().int().min(1).max(65_535).default(8091),
    DASHBOARD_URL: z.url().optional(),
    TEAMS_DEFAULT_ROLE: upperEnum(['ADMIN', 'PROGRAM', 'MANAGER', 'TEAM_LEAD', 'VIEWER']).default('TEAM_LEAD'),
    TEAMS_ROLE_ASSIGNMENTS: text.optional(),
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

    if (
      env.DEMO_AS_OF_DATE &&
      (env.DATA_SOURCE !== 'mock' || env.DATA_STORE !== 'memory' || env.NODE_ENV === 'production')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['DEMO_AS_OF_DATE'],
        message: 'DEMO_AS_OF_DATE requires mock data, an in-memory store and a non-production environment.'
      });
    }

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
    if (env.DATA_SOURCE === 'hybrid') {
      requireKeys(
        ['PLANNING_TEAM_ID', 'PLANNING_TEAM_NAME', 'PLANNING_EPIC_ID', 'JIRA_BASE_URL', 'JIRA_API_TOKEN'],
        'DATA_SOURCE=hybrid'
      );
    }
    if (env.FEATURE_FORECAST_SERVICE) requireKeys(['FORECAST_SERVICE_URL'], 'FEATURE_FORECAST_SERVICE=true');
    if (env.DATA_STORE === 'postgres') requireKeys(['DATABASE_URL'], 'DATA_STORE=postgres');
    if (env.API_AUTH_MODE === 'entra') requireKeys(['ENTRA_TENANT_ID', 'ENTRA_API_AUDIENCE'], 'API_AUTH_MODE=entra');
    if (env.NODE_ENV === 'production' && env.API_AUTH_MODE === 'dev') {
      context.addIssue({
        code: 'custom',
        path: ['API_AUTH_MODE'],
        message: 'API_AUTH_MODE=dev is not allowed in production.'
      });
    }
    if (env.FEATURE_MEETING_LOAD) requireKeys(['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID'], 'FEATURE_MEETING_LOAD=true');
    if (env.LLM_ENABLED) {
      requireKeys(['LLM_SPECIALIST_MODEL'], 'LLM_ENABLED=true');
      if (env.LLM_PROVIDER !== 'openai') requireKeys(['LLM_ENDPOINT'], `LLM_PROVIDER=${env.LLM_PROVIDER}`);
      if (env.LLM_PROVIDER === 'openai') requireKeys(['LLM_API_KEY'], 'LLM_PROVIDER=openai');
    }
    if (env.MCP_SERVERS) {
      try {
        JSON.parse(env.MCP_SERVERS);
      } catch {
        context.addIssue({ code: 'custom', path: ['MCP_SERVERS'], message: 'MCP_SERVERS must be a JSON array.' });
      }
    }
    if (env.TEAMS_ROLE_ASSIGNMENTS) {
      try {
        JSON.parse(env.TEAMS_ROLE_ASSIGNMENTS);
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['TEAMS_ROLE_ASSIGNMENTS'],
          message: 'TEAMS_ROLE_ASSIGNMENTS must be a JSON object.'
        });
      }
    }
    if (env.ENTRA_GROUP_TEAM_MAP) {
      try {
        const map = JSON.parse(env.ENTRA_GROUP_TEAM_MAP);
        if (
          !map ||
          Array.isArray(map) ||
          typeof map !== 'object' ||
          Object.values(map).some((teams) => !Array.isArray(teams))
        ) {
          throw new Error('invalid team map');
        }
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['ENTRA_GROUP_TEAM_MAP'],
          message: 'ENTRA_GROUP_TEAM_MAP must map Entra group IDs to arrays of team IDs.'
        });
      }
    }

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
  data: { source: 'mock' | 'real' | 'hybrid'; mockScenario: string; cacheTtlSeconds: number };
  /** Optional fixed Relay snapshot for local, in-memory mock demos only. */
  demoAsOfDate?: string;
  planning: { teamId?: string; teamName?: string; epicId?: string; window?: PlanningWindowConfig };
  http: { userAgent: string; timeoutMs: number };
  jira?: JiraConfig;
  workday?: WorkdayConfig;
  aha?: AhaConfig;
  forecastService?: { baseUrl: string };
  graph?: { tenantId: string; clientId: string; clientSecret?: string };
  sync: { intervalSeconds: number; port: number };
  llm?: LlmConfig;
  contentSafety?: { endpoint: string; key?: string };
  mcpServers: unknown[];
  knowledge: {
    index: 'memory' | 'postgres' | 'azure-search';
    docsDir?: string;
    azureSearch?: { endpoint: string; key?: string; indexName: string };
    confluence?: { baseUrl: string; email: string; token: string; spaceIds: string[] };
    sharePointDriveId?: string;
  };
  store: StoreConfig;
  api: {
    port: number;
    authMode: 'entra' | 'dev';
    /** Per-user request limit; raise only for load-test environments. */
    requestsPerMinute: number;
    entra?: { tenantId: string; audience: string; groupTeamMap: Record<string, string[]> };
    allowedOrigins: string[];
    publicUrl?: string;
    mcpPort: number;
    dashboardUrl?: string;
  };
  teams: { defaultRole: string; roleAssignments: Record<string, string[]> };
  flags: FeatureFlags;
}

export interface LlmConfig {
  provider: 'azure-foundry' | 'openai' | 'openai-compatible';
  endpoint?: string;
  apiKey?: string;
  apiVersion: string;
  routerModel?: string;
  specialistModel: string;
  reasoningModel?: string;
  fallbackModel?: string;
  embeddingModel: string;
  embeddingDimensions: number;
  timeoutMs: number;
  dailyTokenBudget: number;
}

export type StoreConfig =
  | { kind: 'memory' }
  | {
      kind: 'postgres';
      databaseUrl: string;
      /** entra: managed identity access tokens instead of a password in the URL. */
      databaseAuth: 'password' | 'entra';
      /** Managed identities the migration job grants data access (Entra auth only). */
      appRoles: string[];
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
    demoAsOfDate: env.DEMO_AS_OF_DATE,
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
    llm:
      env.LLM_ENABLED && env.LLM_SPECIALIST_MODEL
        ? {
            provider: env.LLM_PROVIDER,
            endpoint: env.LLM_ENDPOINT,
            apiKey: env.LLM_API_KEY,
            apiVersion: env.LLM_API_VERSION,
            routerModel: env.LLM_ROUTER_MODEL,
            specialistModel: env.LLM_SPECIALIST_MODEL,
            reasoningModel: env.LLM_REASONING_MODEL,
            fallbackModel: env.LLM_FALLBACK_MODEL,
            embeddingModel: env.LLM_EMBEDDING_MODEL,
            embeddingDimensions: env.LLM_EMBEDDING_DIMENSIONS,
            timeoutMs: env.LLM_TIMEOUT_MS,
            dailyTokenBudget: env.LLM_DAILY_TOKEN_BUDGET
          }
        : undefined,
    contentSafety: env.CONTENT_SAFETY_ENDPOINT
      ? { endpoint: env.CONTENT_SAFETY_ENDPOINT, key: env.CONTENT_SAFETY_KEY }
      : undefined,
    mcpServers: env.MCP_SERVERS ? (JSON.parse(env.MCP_SERVERS) as unknown[]) : [],
    knowledge: {
      index: env.KNOWLEDGE_INDEX,
      docsDir: env.KNOWLEDGE_DOCS_DIR,
      azureSearch: env.AZURE_SEARCH_ENDPOINT
        ? { endpoint: env.AZURE_SEARCH_ENDPOINT, key: env.AZURE_SEARCH_KEY, indexName: env.AZURE_SEARCH_INDEX }
        : undefined,
      confluence:
        env.CONFLUENCE_BASE_URL && env.CONFLUENCE_EMAIL && env.CONFLUENCE_API_TOKEN && env.CONFLUENCE_SPACE_IDS
          ? {
              baseUrl: env.CONFLUENCE_BASE_URL,
              email: env.CONFLUENCE_EMAIL,
              token: env.CONFLUENCE_API_TOKEN,
              spaceIds: env.CONFLUENCE_SPACE_IDS.split(',')
                .map((id) => id.trim())
                .filter(Boolean)
            }
          : undefined,
      sharePointDriveId: env.SHAREPOINT_DRIVE_ID
    },
    store:
      env.DATA_STORE === 'postgres' && env.DATABASE_URL
        ? {
            kind: 'postgres',
            databaseUrl: env.DATABASE_URL,
            databaseAuth: env.DATABASE_AUTH,
            appRoles: env.DATABASE_APP_ROLES ? env.DATABASE_APP_ROLES.split(',') : [],
            redisUrl: env.REDIS_URL,
            serviceBusConnectionString: env.SERVICEBUS_CONNECTION_STRING,
            serviceBusNamespace: env.SERVICEBUS_NAMESPACE,
            blobConnectionString: env.BLOB_CONNECTION_STRING,
            blobAccountUrl: env.BLOB_ACCOUNT_URL
          }
        : { kind: 'memory' },
    api: {
      port: env.API_PORT,
      requestsPerMinute: env.API_RATE_LIMIT_PER_MINUTE,
      authMode: env.API_AUTH_MODE,
      entra:
        env.ENTRA_TENANT_ID && env.ENTRA_API_AUDIENCE
          ? {
              tenantId: env.ENTRA_TENANT_ID,
              audience: env.ENTRA_API_AUDIENCE,
              groupTeamMap: env.ENTRA_GROUP_TEAM_MAP
                ? (JSON.parse(env.ENTRA_GROUP_TEAM_MAP) as Record<string, string[]>)
                : {}
            }
          : undefined,
      allowedOrigins: (env.API_ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
      publicUrl: env.API_PUBLIC_URL,
      mcpPort: env.MCP_PORT,
      dashboardUrl: env.DASHBOARD_URL
    },
    teams: {
      defaultRole: env.TEAMS_DEFAULT_ROLE,
      roleAssignments: env.TEAMS_ROLE_ASSIGNMENTS
        ? (JSON.parse(env.TEAMS_ROLE_ASSIGNMENTS) as Record<string, string[]>)
        : {}
    },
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
