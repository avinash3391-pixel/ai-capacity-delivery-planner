import { createHash, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PlanningDatasetProvider } from '@planner/connectors';
import { datasetHash, feedbackSummary, type DataPlatform } from '@planner/data';
import { scenarioOperationSchema, type PlanningDataset, type ValidatedAssessment } from '@planner/domain';
import { calibrationReport } from '@planner/planning';
import {
  canUse,
  ToolError,
  type CapacityPlannerAgent,
  type Principal,
  type ToolContext,
  type ToolRegistry,
  type ToolScope
} from '@planner/intelligence';
import { AuthError, type Authenticator } from '@planner/intelligence';
import { assessmentToPptx, planToCsv } from './exports.js';

export interface ApiDependencies {
  datasets: PlanningDatasetProvider;
  registry: ToolRegistry;
  agent: CapacityPlannerAgent;
  platform: DataPlatform;
  authenticate: Authenticator;
  epicId: string;
  writeBackEnabled?: boolean;
  allowedOrigins?: string[];
  publicUrl?: string;
  requestsPerMinute?: number;
}

type Handler = (context: {
  request: FastifyRequest;
  reply: FastifyReply;
  principal: Principal;
  input: Record<string, unknown>;
  dataset?: PlanningDataset;
}) => Promise<unknown>;

interface RouteSpec {
  method: 'GET' | 'POST';
  path: string;
  operationId: string;
  summary: string;
  tag: string;
  query?: z.ZodObject;
  body?: z.ZodObject;
  /** Team-scoped routes load the dataset and check the :teamId parameter. */
  team?: boolean;
  scope?: ToolScope;
  idempotent?: boolean;
  produces?: string;
  handler: Handler;
}

const targetDate = z.iso.date().optional();
const limit = z.coerce.number().int().min(1).max(200).default(50);
const decodeCursor = (cursor?: string) => (cursor ? Number(Buffer.from(cursor, 'base64url').toString('utf8')) || 0 : 0);
const encodeCursor = (offset: number) => Buffer.from(String(offset)).toString('base64url');

const toolErrorStatus: Record<ToolError['code'], number> = {
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  RATE_LIMITED: 429,
  DISABLED: 409,
  APPROVAL_REQUIRED: 409
};

export function buildServer(deps: ApiDependencies): { app: FastifyInstance; openapi: Record<string, unknown> } {
  const app = Fastify({ logger: false, bodyLimit: 262_144 });
  const context = (dataset: PlanningDataset, principal: Principal): ToolContext => ({
    dataset,
    epicId: deps.epicId,
    principal,
    flags: { writeBack: deps.writeBackEnabled ?? false },
    audit: deps.platform.audit,
    rateLimiter: deps.platform.rateLimiter
  });
  const tool =
    (name: string, map: (input: Record<string, unknown>) => unknown = (input) => input): Handler =>
    async ({ principal, input, dataset }) =>
      deps.registry.invoke(name, map(input), context(dataset ?? (await deps.datasets.getDataset()), principal));
  const thread = (principal: Principal, threadId: string) => `${principal.userId}:${threadId}`;

  const routes: RouteSpec[] = [
    {
      method: 'GET',
      path: '/v1/me',
      operationId: 'getMe',
      summary: 'Signed-in principal and roles',
      tag: 'identity',
      handler: async ({ principal }) => principal
    },
    {
      method: 'GET',
      path: '/v1/tools',
      operationId: 'listTools',
      summary: 'Planning tools available to the caller, with JSON schemas',
      tag: 'tools',
      handler: async ({ principal }) => deps.registry.describe(principal)
    },
    {
      method: 'POST',
      path: '/v1/tools/:name',
      operationId: 'invokeTool',
      summary: 'Invoke a planning tool by name (RBAC, validation, rate limits and approvals apply)',
      tag: 'tools',
      body: z.object({ input: z.record(z.string(), z.unknown()).default({}) }),
      idempotent: true,
      handler: async ({ request, principal, input }) =>
        deps.registry.invoke(
          (request.params as { name: string }).name,
          input.input,
          context(await deps.datasets.getDataset(), principal)
        )
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/capacity',
      operationId: 'getCapacity',
      summary: 'Team capacity, equation and skill coverage',
      tag: 'planning',
      team: true,
      handler: tool('get_team_capacity', () => ({}))
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/assessment',
      operationId: 'getAssessment',
      summary: 'Validated delivery assessment for a target date or an earliest-date forecast',
      tag: 'planning',
      team: true,
      query: z.object({ targetDate, kind: z.enum(['TARGET_DATE', 'DELIVERY_FORECAST']).default('TARGET_DATE') }),
      handler: tool('assess_delivery_date', (input) => ({ targetDate: input.targetDate, requestKind: input.kind }))
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/schedule',
      operationId: 'getSchedule',
      summary: 'Day-by-day schedule and critical path',
      tag: 'planning',
      team: true,
      query: z.object({ targetDate }),
      handler: tool('schedule_delivery')
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/forecast',
      operationId: 'getForecast',
      summary: 'Seeded Monte Carlo completion range (uncalibrated label)',
      tag: 'planning',
      team: true,
      handler: tool('forecast_completion', () => ({}))
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/risks',
      operationId: 'getRisks',
      summary: 'Delivery risks and the deterministic risk index',
      tag: 'planning',
      team: true,
      query: z.object({ targetDate }),
      handler: tool('calculate_delivery_risk')
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/recommendations',
      operationId: 'getRecommendations',
      summary: 'Evaluated recovery options and the combined recovery plan',
      tag: 'planning',
      team: true,
      query: z.object({ targetDate }),
      handler: tool('generate_recommendations')
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/skills',
      operationId: 'findSkills',
      summary: 'People with a skill, ranked with reasons',
      tag: 'planning',
      team: true,
      query: z.object({ skill: z.string().min(1).max(80) }),
      handler: tool('find_skill_matches')
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/dependencies',
      operationId: 'getDependencies',
      summary: 'External dependencies and affected work',
      tag: 'planning',
      team: true,
      handler: tool('analyze_dependencies', () => ({}))
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/work-items',
      operationId: 'listWorkItems',
      summary: 'Open work items (cursor pagination)',
      tag: 'planning',
      team: true,
      query: z.object({
        filter: z.enum(['ALL', 'BUGS', 'CARRY_OVER', 'UNASSIGNED']).default('ALL'),
        limit,
        cursor: z.string().max(64).optional()
      }),
      handler: async (call) => {
        const items = (await tool('list_work_items', (input) => ({ filter: input.filter }))(call)) as unknown[];
        const offset = decodeCursor(call.input.cursor as string | undefined);
        const size = call.input.limit as number;
        return {
          items: items.slice(offset, offset + size),
          nextCursor: offset + size < items.length ? encodeCursor(offset + size) : null
        };
      }
    },
    {
      method: 'POST',
      path: '/v1/teams/:teamId/scenarios',
      operationId: 'simulateScenario',
      summary: 'What-if comparison of scenario operations against the baseline',
      tag: 'planning',
      team: true,
      idempotent: true,
      body: z.object({ operations: z.array(scenarioOperationSchema).min(1).max(10), targetDate }),
      handler: tool('simulate_scenario')
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/data-health',
      operationId: 'getDataHealth',
      summary: 'As-of date, refresh times and source health',
      tag: 'planning',
      team: true,
      handler: tool('get_data_freshness', () => ({}))
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/audit',
      operationId: 'listAudit',
      summary: 'Recent audit events (managers and administrators)',
      tag: 'governance',
      team: true,
      scope: 'team:write',
      query: z.object({ limit }),
      handler: async ({ dataset, input }) => deps.platform.audit.recent(dataset?.teamId ?? '', input.limit as number)
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/calibration',
      operationId: 'getForecastCalibration',
      summary: 'How past forecasts compared with actual completions (observed frequencies, not probabilities)',
      tag: 'learning',
      team: true,
      handler: async ({ dataset }) => {
        const teamId = dataset?.teamId ?? '';
        const predictions = await deps.platform.learning.predictions(teamId, deps.epicId);
        return {
          report: calibrationReport(predictions, await deps.platform.learning.outcomes(teamId)),
          recent: predictions.slice(-20)
        };
      }
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/feedback',
      operationId: 'getAssistantFeedback',
      summary: 'Assistant feedback for the last N days, with negative ratings by intent (managers and administrators)',
      tag: 'learning',
      team: true,
      scope: 'team:write',
      query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
      handler: async ({ dataset, input }) => {
        const to = new Date();
        const from = new Date(to.getTime() - (input.days as number) * 86_400_000);
        return feedbackSummary(deps.platform.audit, dataset?.teamId ?? '', from.toISOString(), to.toISOString());
      }
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/exports/plan.csv',
      operationId: 'exportPlanCsv',
      summary: 'Schedule export as CSV',
      tag: 'exports',
      team: true,
      produces: 'text/csv',
      query: z.object({ targetDate }),
      handler: async (call) => {
        const assessment = (await tool('assess_delivery_date', (input) => ({ targetDate: input.targetDate }))(
          call
        )) as ValidatedAssessment;
        call.reply.header('content-disposition', 'attachment; filename="plan.csv"').type('text/csv; charset=utf-8');
        return planToCsv(assessment.evidence.plan);
      }
    },
    {
      method: 'GET',
      path: '/v1/teams/:teamId/exports/plan.pptx',
      operationId: 'exportPlanPptx',
      summary: 'Executive summary as PowerPoint',
      tag: 'exports',
      team: true,
      produces: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      query: z.object({ targetDate }),
      handler: async (call) => {
        const assessment = (await tool('assess_delivery_date', (input) => ({ targetDate: input.targetDate }))(
          call
        )) as ValidatedAssessment;
        call.reply
          .header('content-disposition', 'attachment; filename="plan.pptx"')
          .type('application/vnd.openxmlformats-officedocument.presentationml.presentation');
        return assessmentToPptx(assessment);
      }
    },
    {
      method: 'POST',
      path: '/v1/assistant/messages',
      operationId: 'askAssistant',
      summary: 'Ask the planning assistant; reuse threadId for follow-ups',
      tag: 'assistant',
      idempotent: true,
      body: z.object({
        message: z.string().min(1).max(2000),
        threadId: z
          .string()
          .regex(/^[\w-]{8,64}$/)
          .optional()
      }),
      handler: async ({ principal, input }) => {
        const threadId = (input.threadId as string | undefined) ?? randomUUID();
        const reply = await deps.agent.respondDetailed(input.message as string, {
          threadId: thread(principal, threadId),
          principal
        });
        return { ...reply, threadId };
      }
    },
    {
      method: 'POST',
      path: '/v1/assistant/approvals',
      operationId: 'resolveApproval',
      summary: 'Approve or reject a pending write action',
      tag: 'assistant',
      scope: 'team:write',
      body: z.object({ threadId: z.string().regex(/^[\w-]{8,64}$/), approved: z.boolean() }),
      handler: async ({ principal, input }) => {
        const threadId = input.threadId as string;
        const reply = await deps.agent.resolveApproval(
          thread(principal, threadId),
          { approved: input.approved as boolean, approverId: principal.userId },
          principal
        );
        return { ...reply, threadId };
      }
    },
    {
      method: 'GET',
      path: '/v1/knowledge/search',
      operationId: 'searchKnowledge',
      summary: 'Search team documents the caller may read',
      tag: 'knowledge',
      query: z.object({ q: z.string().min(2).max(500), top: z.coerce.number().int().min(1).max(10).default(5) }),
      handler: tool('search_knowledge', (input) => ({ query: input.q, top: input.top }))
    }
  ];

  app.addHook('onRequest', async (request, reply) => {
    reply
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .header('referrer-policy', 'no-referrer');
    const origin = request.headers.origin;
    if (origin && deps.allowedOrigins?.includes(origin)) {
      reply
        .header('access-control-allow-origin', origin)
        .header('vary', 'Origin')
        .header('access-control-allow-headers', 'authorization, content-type, idempotency-key, if-none-match')
        .header('access-control-allow-methods', 'GET, POST, OPTIONS')
        .header('access-control-expose-headers', 'etag, idempotent-replayed');
    }
  });
  app.options('/*', async (_request, reply) => reply.code(204).send());
  app.get('/v1/health', async () => ({ status: 'ok' }));

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AuthError)
      return reply
        .code(401)
        .header('www-authenticate', 'Bearer')
        .send({ error: 'unauthorized', message: error.message });
    if (error instanceof ToolError)
      return reply.code(toolErrorStatus[error.code]).send({ error: error.code.toLowerCase(), message: error.message });
    if (error instanceof z.ZodError)
      return reply
        .code(400)
        .send({ error: 'invalid_request', message: error.issues[0]?.message ?? 'Invalid request.' });
    if ((error as { statusCode?: number }).statusCode === 413)
      return reply.code(413).send({ error: 'payload_too_large' });
    return reply.code(500).send({ error: 'internal_error', message: 'The request could not be completed.' });
  });

  for (const spec of routes) {
    app.route({
      method: spec.method,
      url: spec.path,
      handler: async (request, reply) => {
        const principal = await deps.authenticate(request.headers);
        const { allowed } = await deps.platform.rateLimiter.hit(
          `api:${principal.userId}`,
          deps.requestsPerMinute ?? 120,
          60
        );
        if (!allowed) throw new ToolError('RATE_LIMITED', 'Too many requests; try again in a minute.');
        if (spec.scope && !canUse(principal, spec.scope))
          throw new ToolError('FORBIDDEN', 'Your role does not allow this operation.');
        const input = {
          ...(spec.query ? spec.query.parse(request.query ?? {}) : {}),
          ...(spec.body ? spec.body.parse(request.body ?? {}) : {})
        } as Record<string, unknown>;

        let dataset: PlanningDataset | undefined;
        if (spec.team) {
          dataset = await deps.datasets.getDataset();
          if ((request.params as { teamId: string }).teamId !== dataset.teamId)
            throw new ToolError('NOT_FOUND', 'Unknown team.');
          if (!principal.teamIds.includes('*') && !principal.teamIds.includes(dataset.teamId))
            throw new ToolError('FORBIDDEN', 'No access to this team.');
        }

        if (spec.method === 'GET' && dataset) {
          const tag = `W/"${datasetHash(dataset).slice(0, 16)}-${createHash('sha256').update(request.url).update(principal.roles.join()).digest('hex').slice(0, 12)}"`;
          reply.header('etag', tag);
          if (request.headers['if-none-match'] === tag) return reply.code(304).send();
        }

        const idempotencyKey = request.headers['idempotency-key'];
        const cacheKey =
          spec.idempotent && typeof idempotencyKey === 'string' && /^[\w-]{8,128}$/.test(idempotencyKey)
            ? `idem:${principal.userId}:${spec.operationId}:${idempotencyKey}`
            : undefined;
        if (cacheKey) {
          const cached = await deps.platform.cache.get<unknown>(cacheKey);
          if (cached !== undefined) return reply.header('idempotent-replayed', 'true').send(cached);
        }
        const result = await spec.handler({ request, reply, principal, input, dataset });
        if (cacheKey) await deps.platform.cache.set(cacheKey, result, 86_400);
        return result;
      }
    });
  }

  const openapi = openApiDocument(routes, deps.publicUrl);
  app.get('/openapi.json', async () => openapi);
  return { app, openapi };
}

function openApiDocument(routes: RouteSpec[], publicUrl = 'http://localhost:8090'): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const spec of routes) {
    const openPath = spec.path.replace(/:(\w+)/g, '{$1}');
    const pathParameters = [...spec.path.matchAll(/:(\w+)/g)].map((match) => ({
      name: match[1],
      in: 'path',
      required: true,
      schema: { type: 'string' }
    }));
    const querySchema = spec.query
      ? (z.toJSONSchema(spec.query, { io: 'input' }) as { properties?: Record<string, unknown>; required?: string[] })
      : undefined;
    const queryParameters = Object.entries(querySchema?.properties ?? {}).map(([name, schema]) => ({
      name,
      in: 'query',
      required: querySchema?.required?.includes(name) ?? false,
      schema
    }));
    paths[openPath] ??= {};
    paths[openPath][spec.method.toLowerCase()] = {
      operationId: spec.operationId,
      summary: spec.summary,
      tags: [spec.tag],
      parameters: [
        ...pathParameters,
        ...queryParameters,
        ...(spec.idempotent
          ? [{ name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', maxLength: 128 } }]
          : [])
      ],
      ...(spec.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: z.toJSONSchema(spec.body, { io: 'input' }) } }
            }
          }
        : {}),
      responses: {
        '200': {
          description: 'Success',
          content: {
            [spec.produces ?? 'application/json']: {
              schema: spec.produces ? { type: 'string', format: 'binary' } : { type: 'object' }
            }
          }
        },
        ...(spec.method === 'GET' && spec.team ? { '304': { description: 'Not modified (ETag)' } } : {}),
        '400': { $ref: '#/components/responses/Error' },
        '401': { $ref: '#/components/responses/Error' },
        '403': { $ref: '#/components/responses/Error' },
        '429': { $ref: '#/components/responses/Error' }
      }
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'AI Capacity & Delivery Planner API',
      version: '1.0.0',
      description:
        'Deterministic capacity, delivery, scenario and knowledge APIs. Numbers come from the planning engine; nothing here is a delivery probability.'
    },
    servers: [{ url: publicUrl }],
    security: [{ entra: [] }],
    paths,
    components: {
      securitySchemes: {
        entra: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Microsoft Entra ID access token' }
      },
      responses: {
        Error: {
          description: 'Error',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { error: { type: 'string' }, message: { type: 'string' } },
                required: ['error']
              }
            }
          }
        }
      }
    }
  };
}
