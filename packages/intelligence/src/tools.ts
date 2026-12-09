import { z } from 'zod';
import type { AuditLog, RateLimiter } from '@planner/data';
import { scenarioOperationSchema, type PlanningDataset } from '@planner/domain';
import { countEvent, traced } from '@planner/platform';
import {
  addDays,
  assessSkillFeasibility,
  buildDeliveryPlan,
  calculateTeamCapacity,
  capacityEquation,
  compareScenario,
  estimateEffort,
  estimateSprint,
  findSkillCandidates,
  isOpenWork,
  resolveSkillMention,
  riskIndex,
  ScenarioError,
  todayIso,
  validateDeliveryAssessment
} from '@planner/planning';

export const roles = ['ADMIN', 'PROGRAM', 'MANAGER', 'TEAM_LEAD', 'VIEWER'] as const;
export type Role = (typeof roles)[number];
export type ToolScope = 'team:read' | 'team:plan' | 'leave:read' | 'team:write';

export const roleScopes: Record<Role, ToolScope[]> = {
  ADMIN: ['team:read', 'team:plan', 'leave:read', 'team:write'],
  MANAGER: ['team:read', 'team:plan', 'leave:read', 'team:write'],
  PROGRAM: ['team:read', 'team:plan'],
  TEAM_LEAD: ['team:read', 'team:plan'],
  VIEWER: ['team:read']
};

export interface Principal {
  userId: string;
  roles: Role[];
  /** Team ids the principal may read; "*" grants every team. */
  teamIds: string[];
  /** Directory group ids, used to trim knowledge results to documents the user may read. */
  groups?: string[];
}

export interface KnowledgeHit {
  id: string;
  title: string;
  url?: string;
  snippet: string;
  score: number;
  source: string;
}

export interface KnowledgeSearch {
  search(teamId: string, query: string, options: { top: number; principal: Principal }): Promise<KnowledgeHit[]>;
}

export interface WriteBack {
  addComment(workItemId: string, text: string): Promise<{ id: string }>;
}

export interface ToolContext {
  dataset: PlanningDataset;
  epicId: string;
  principal: Principal;
  flags: { writeBack: boolean };
  audit?: AuditLog;
  rateLimiter?: RateLimiter;
  knowledge?: KnowledgeSearch;
  writeBack?: WriteBack;
  /** Optional semantic similarity (0-1) of a query to completed-work records, keyed by record id. */
  similarWork?: (query: string, records: { id: string; text: string }[]) => Promise<Map<string, number>>;
  /** Set only after a human approved this exact write request. */
  approvedBy?: string;
}

export interface ToolDefinition<I = unknown, O = unknown> {
  name: string;
  description: string;
  access: 'READ' | 'WRITE';
  scope: ToolScope;
  input: z.ZodType<I>;
  rateLimitPerMinute?: number;
  execute(context: ToolContext, input: I): Promise<O> | O;
}

export class ToolError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'INVALID_INPUT' | 'FORBIDDEN' | 'RATE_LIMITED' | 'DISABLED' | 'APPROVAL_REQUIRED',
    message: string
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

export const canUse = (principal: Principal, scope: ToolScope) =>
  principal.roles.some((role) => roleScopes[role].includes(scope));

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register<I, O>(definition: ToolDefinition<I, O>): this {
    if (this.tools.has(definition.name)) throw new Error(`Tool ${definition.name} is already registered.`);
    this.tools.set(definition.name, definition as unknown as ToolDefinition);
    return this;
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(principal?: Principal): ToolDefinition[] {
    return [...this.tools.values()].filter((tool) => !principal || canUse(principal, tool.scope));
  }

  /** JSON-schema descriptions for LLM function calling and MCP. */
  describe(principal?: Principal) {
    return this.list(principal).map((tool) => ({
      name: tool.name,
      description: tool.description,
      access: tool.access,
      inputSchema: z.toJSONSchema(tool.input as z.ZodType)
    }));
  }

  async invoke<O = unknown>(name: string, rawInput: unknown, context: ToolContext): Promise<O> {
    // Unknown names are collapsed so caller input cannot create unbounded metric series.
    const tool = this.tools.has(name) ? name : 'unknown';
    return traced(`tool ${tool}`, { 'planner.tool': tool }, async () => {
      try {
        return await this.run<O>(name, rawInput, context);
      } catch (error) {
        if (error instanceof ToolError) countEvent('tool.error', { tool, code: error.code });
        throw error;
      }
    });
  }

  private async run<O>(name: string, rawInput: unknown, context: ToolContext): Promise<O> {
    const tool = this.tools.get(name);
    if (!tool) throw new ToolError('NOT_FOUND', `Unknown tool ${name}.`);
    const { principal, dataset } = context;
    if (!canUse(principal, tool.scope)) throw new ToolError('FORBIDDEN', `Your role does not allow ${name}.`);
    if (!principal.teamIds.includes('*') && !principal.teamIds.includes(dataset.teamId)) {
      throw new ToolError('FORBIDDEN', `You do not have access to team ${dataset.teamName}.`);
    }
    const parsed = tool.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new ToolError(
        'INVALID_INPUT',
        `Invalid input for ${name}: ${parsed.error.issues[0]?.message ?? 'invalid'}`
      );
    }
    if (tool.access === 'WRITE') {
      if (!context.flags.writeBack) throw new ToolError('DISABLED', 'Write-back is disabled for this environment.');
      if (!context.approvedBy) throw new ToolError('APPROVAL_REQUIRED', `${name} needs explicit human approval.`);
    }
    if (tool.rateLimitPerMinute && context.rateLimiter) {
      const { allowed } = await context.rateLimiter.hit(
        `tool:${name}:${principal.userId}`,
        tool.rateLimitPerMinute,
        60
      );
      if (!allowed) throw new ToolError('RATE_LIMITED', `Too many ${name} requests; try again in a minute.`);
    }
    const result = await Promise.resolve()
      .then(() => tool.execute(context, parsed.data))
      .catch((error: unknown) => {
        if (error instanceof ScenarioError) throw new ToolError('INVALID_INPUT', error.message);
        throw error;
      });
    if (tool.access === 'WRITE' || tool.scope === 'leave:read') {
      await context.audit?.append({
        teamId: dataset.teamId,
        actor: principal.userId,
        action: `tool.${name}`,
        details: { input: parsed.data as Record<string, unknown>, approvedBy: context.approvedBy ?? null }
      });
    }
    return result as O;
  }
}

const empty = z.object({}).strict();
const targetDate = z.iso.date().optional();
const workFilter = z.enum(['ALL', 'OPEN', 'BUGS', 'CARRY_OVER', 'UNASSIGNED']);
const workQuery = z.object({
  filter: workFilter.default('ALL'),
  epicId: z.string().trim().min(1).max(80).optional(),
  version: z.string().trim().min(1).max(120).optional(),
  statusName: z.string().trim().min(1).max(120).optional()
});

const name = (dataset: PlanningDataset, id?: string, fallback?: string) =>
  fallback ?? dataset.employees.find((person) => person.id === id)?.name ?? 'Unassigned';

function plan(context: ToolContext, date?: string, includeForecast = false) {
  return buildDeliveryPlan(context.dataset, context.epicId, { targetDate: date, includeForecast });
}

export function createPlanningTools(): ToolRegistry {
  return new ToolRegistry()
    .register({
      name: 'get_team_capacity',
      description:
        'Calendar-based team capacity for the planning window with the reconcilable capacity equation and skill coverage.',
      access: 'READ',
      scope: 'team:read',
      input: empty,
      execute: ({ dataset, epicId }) => {
        const team = calculateTeamCapacity(dataset, epicId);
        return { team, equation: capacityEquation(team), feasibility: assessSkillFeasibility(dataset, team) };
      }
    })
    .register({
      name: 'get_sprint_workload',
      description: 'Remaining assigned work in the current sprint, grouped by assignee.',
      access: 'READ',
      scope: 'team:read',
      input: empty,
      execute: ({ dataset }) => {
        const items = dataset.workItems.filter(
          (item) => item.sprintName === dataset.currentSprintName && item.status !== 'DONE' && !item.deferredTo
        );
        const byAssignee = new Map<
          string,
          { assignee: string; remainingHours: number; items: { id: string; title: string; remainingHours: number }[] }
        >();
        for (const item of items) {
          const assignee = name(dataset, item.assignedEmployeeId, item.assigneeName);
          const entry = byAssignee.get(assignee) ?? { assignee, remainingHours: 0, items: [] };
          entry.items.push({ id: item.id, title: item.title, remainingHours: item.remainingHours });
          entry.remainingHours += item.remainingHours;
          byAssignee.set(assignee, entry);
        }
        return { sprintName: dataset.currentSprintName, assignments: [...byAssignee.values()] };
      }
    })
    .register({
      name: 'estimate_sprint',
      description:
        'Specific-sprint P25/P50/P75 effort and required working days from similar history, skill allocation and daily capacity.',
      access: 'READ',
      scope: 'team:plan',
      input: z.object({ sprintName: z.string().min(1).max(120).optional() }),
      execute: ({ dataset }, { sprintName }) => {
        const selected = sprintName ?? dataset.currentSprintName;
        if (!selected) throw new ToolError('INVALID_INPUT', 'A sprint name is required.');
        try {
          return estimateSprint(dataset, selected);
        } catch (error) {
          throw new ToolError('INVALID_INPUT', error instanceof Error ? error.message : 'Sprint cannot be estimated.');
        }
      }
    })
    .register({
      name: 'get_person_allocation',
      description: 'One person’s net capacity, assigned work and overallocation in the planning window.',
      access: 'READ',
      scope: 'team:read',
      input: z.object({ employeeId: z.string().min(1) }),
      execute: ({ dataset, epicId }, { employeeId }) => {
        const person = calculateTeamCapacity(dataset, epicId).people.find((entry) => entry.employeeId === employeeId);
        if (!person) throw new ToolError('NOT_FOUND', `No team member ${employeeId}.`);
        const items = dataset.workItems.filter((item) => item.assignedEmployeeId === employeeId && isOpenWork(item));
        return {
          person,
          items: items.map((item) => ({
            id: item.id,
            title: item.title,
            remainingHours: item.remainingHours,
            priority: item.priority
          }))
        };
      }
    })
    .register({
      name: 'find_skill_matches',
      description:
        'People with a skill, ranked by qualification, evidence confidence and unallocated hours, with reasons.',
      access: 'READ',
      scope: 'team:read',
      input: z.object({ skill: z.string().min(1).max(80) }),
      execute: ({ dataset, epicId }, { skill }) => {
        const resolved = resolveSkillMention(dataset, skill);
        return { skill: resolved, candidates: resolved ? findSkillCandidates(dataset, resolved, { epicId }) : [] };
      }
    })
    .register({
      name: 'list_work_items',
      description: 'Open work items, optionally only bugs, carry-over or unassigned task-level work.',
      access: 'READ',
      scope: 'team:read',
      input: workQuery,
      execute: ({ dataset }, { filter, epicId, version, statusName }) => {
        const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
        const scopeIds = new Set<string>();
        if (epicId) {
          scopeIds.add(epicId.toUpperCase());
          let changed = true;
          while (changed) {
            changed = false;
            for (const item of dataset.workItems) {
              if (item.parentWorkItemId && scopeIds.has(item.parentWorkItemId.toUpperCase()) && !scopeIds.has(item.id.toUpperCase())) {
                scopeIds.add(item.id.toUpperCase());
                changed = true;
              }
            }
          }
        }
        const matchesStatus = (candidate?: string) => {
          if (!statusName) return true;
          const wanted = normalized(statusName);
          const actual = candidate ? normalized(candidate) : '';
          const preQa = new Set(['preqa', 'readyforqa', 'awaitingqa', 'readyforqatesting']);
          return preQa.has(wanted) ? preQa.has(actual) : actual === wanted;
        };
        return dataset.workItems
          .filter((item) => item.status !== 'DONE' && !item.deferredTo)
          .filter((item) => {
            if (filter === 'BUGS') return item.type === 'BUG';
            if (filter === 'CARRY_OVER') return item.isCarryOver === true || (item.carryOverCount ?? 0) > 0;
            if (filter === 'UNASSIGNED')
              return (
                !item.assignedEmployeeId && !item.assigneeName && item.type !== 'INITIATIVE' && item.type !== 'EPIC'
              );
            return true;
          })
          .filter((item) => !scopeIds.size || scopeIds.has(item.id.toUpperCase()))
          .filter(
            (item) =>
              !version ||
              item.fixVersions?.some((candidate) => normalized(candidate) === normalized(version)) === true
          )
          .filter((item) => matchesStatus(item.statusName))
          .map((item) => ({ ...item, assignee: name(dataset, item.assignedEmployeeId, item.assigneeName) }));
      }
    })
    .register({
      name: 'analyze_dependencies',
      description: 'External dependencies with required and forecast dates, lateness and the epic work they affect.',
      access: 'READ',
      scope: 'team:read',
      input: empty,
      execute: ({ dataset }) =>
        dataset.dependencies.map((dependency) => ({
          ...dependency,
          affectedWorkItemIds: dataset.workItems
            .filter((item) => item.dependencyIds.includes(dependency.id))
            .map((item) => item.id)
        }))
    })
    .register({
      name: 'get_critical_path',
      description: 'The chain of work and dependencies that sets the earliest calculable completion date.',
      access: 'READ',
      scope: 'team:read',
      input: z.object({ targetDate }),
      execute: (context, input) => {
        const schedule = plan(context, input.targetDate).schedule;
        return { completionDate: schedule?.completionDate, criticalPath: schedule?.criticalPath ?? [] };
      }
    })
    .register({
      name: 'calculate_delivery_risk',
      description:
        'Rule-based delivery risks with evidence ids and the deterministic 0-100 risk index (not a probability).',
      access: 'READ',
      scope: 'team:read',
      input: z.object({ targetDate }),
      execute: (context, input) => {
        const result = plan(context, input.targetDate);
        return { risks: result.risks, riskIndex: riskIndex(result.risks, result.feasibility.shortfallHours) };
      }
    })
    .register({
      name: 'get_data_freshness',
      description: 'As-of date, per-source refresh times and source health.',
      access: 'READ',
      scope: 'team:read',
      input: empty,
      execute: ({ dataset }) => ({
        asOfDate: dataset.asOfDate,
        dataSource: dataset.dataSource,
        sourceTimestamps: dataset.sourceTimestamps ?? {},
        sourceHealth: dataset.sourceHealth ?? {}
      })
    })
    .register({
      name: 'get_meeting_load',
      description: 'Team-level average meeting hours per working day (aggregated; no meeting details).',
      access: 'READ',
      scope: 'team:read',
      input: empty,
      execute: ({ dataset }) => ({ teamMeetingLoadHoursPerDay: dataset.teamMeetingLoadHoursPerDay ?? null })
    })
    .register({
      name: 'explain_calculation',
      description:
        'Plain-language explanation of how capacity, the schedule, the forecast range or the risk index is calculated.',
      access: 'READ',
      scope: 'team:read',
      input: z.object({ topic: z.enum(['capacity', 'schedule', 'forecast', 'risk_index']) }),
      execute: ({ dataset, epicId }, { topic }) => {
        const explanations = {
          capacity: `Gross hours are working days x hours per day x FTE; holidays, leave, recurring overhead and other assigned work are subtracted. Current figures: ${capacityEquation(calculateTeamCapacity(dataset, epicId))}.`,
          schedule:
            'Each person works ready items day by day in target-date order, then priority; work waits for dependency forecast dates and blocking items.',
          forecast:
            'Remaining effort is resampled from historical actual/estimate ratios in seeded simulation runs and re-scheduled; the range is uncalibrated until rolling-origin backtests pass.',
          risk_index:
            'The index starts at 100 and subtracts 10 per high, 3 per medium and 1 per low risk plus a capped skill-shortfall penalty. It is not a probability.'
        };
        return { topic, explanation: explanations[topic] };
      }
    })
    .register({
      name: 'search_knowledge',
      description:
        'Search indexed team documents (policies, ADRs, runbooks) the user may access; results are non-authoritative context with citations.',
      access: 'READ',
      scope: 'team:read',
      rateLimitPerMinute: 30,
      input: z.object({ query: z.string().min(2).max(500), top: z.number().int().min(1).max(10).default(5) }),
      execute: async ({ knowledge, dataset, principal }, { query, top }) =>
        knowledge ? knowledge.search(dataset.teamId, query, { top, principal }) : []
    })
    .register({
      name: 'assess_delivery_date',
      description:
        'Validated delivery assessment for a target date or an earliest-date forecast, with verdict, evidence and issues.',
      access: 'READ',
      scope: 'team:plan',
      input: z.object({ targetDate, requestKind: z.enum(['TARGET_DATE', 'DELIVERY_FORECAST']).default('TARGET_DATE') }),
      execute: (context, input) => {
        const result = plan(context, input.targetDate, true);
        return validateDeliveryAssessment(context.dataset, result, context.epicId, {
          requestedTargetDate: input.targetDate,
          requestKind: input.requestKind
        });
      }
    })
    .register({
      name: 'schedule_delivery',
      description: 'Day-by-day schedule with per-item start and finish dates and the earliest calculable completion.',
      access: 'READ',
      scope: 'team:plan',
      input: z.object({ targetDate }),
      execute: (context, input) => plan(context, input.targetDate).schedule
    })
    .register({
      name: 'forecast_completion',
      description:
        'Seeded Monte Carlo completion range (typical and cautious dates) from historical estimate accuracy; labelled uncalibrated.',
      access: 'READ',
      scope: 'team:plan',
      input: z.object({ runs: z.number().int().min(100).max(2000).default(500) }),
      execute: ({ dataset, epicId }, { runs }) =>
        buildDeliveryPlan(dataset, epicId, { includeForecast: true, forecastRuns: runs, includeRecommendations: false })
          .forecast
    })
    .register({
      name: 'simulate_scenario',
      description:
        'What-if analysis: apply scenario operations (leave, defer, reassign, add capacity, shift dependency, ...) and compare with the baseline.',
      access: 'READ',
      scope: 'team:plan',
      rateLimitPerMinute: 20,
      input: z.object({ operations: z.array(scenarioOperationSchema).min(1).max(10), targetDate }),
      execute: ({ dataset, epicId }, { operations, targetDate: date }) =>
        compareScenario(dataset, operations, epicId, date)
    })
    .register({
      name: 'compare_scenarios',
      description: 'Compare several named scenarios against the same baseline.',
      access: 'READ',
      scope: 'team:plan',
      rateLimitPerMinute: 10,
      input: z.object({
        scenarios: z
          .array(
            z.object({ name: z.string().min(1).max(80), operations: z.array(scenarioOperationSchema).min(1).max(10) })
          )
          .min(1)
          .max(5)
      }),
      execute: ({ dataset, epicId }, { scenarios }) =>
        scenarios.map((scenario) => ({ name: scenario.name, ...compareScenario(dataset, scenario.operations, epicId) }))
    })
    .register({
      name: 'generate_recommendations',
      description:
        'Recovery options evaluated through the scenario engine with effects and trade-offs, plus the best combined recovery plan.',
      access: 'READ',
      scope: 'team:plan',
      input: z.object({ targetDate }),
      execute: (context, input) => {
        const result = plan(context, input.targetDate);
        return {
          targetDate: result.targetDate,
          recommendations: result.recommendations,
          recoveryPlan: result.recoveryPlan
        };
      }
    })
    .register({
      name: 'estimate_effort',
      description: 'Effort range (P25-P75 hours) from similar completed work, with the matched records as evidence.',
      access: 'READ',
      scope: 'team:plan',
      input: z.object({
        title: z.string().min(3).max(200),
        requiredSkills: z.array(z.string().min(1)).max(10).default([]),
        estimateHours: z.number().positive().max(2000).optional()
      }),
      execute: async ({ dataset, similarWork }, input) => {
        const history = dataset.history ?? [];
        const scores = similarWork
          ? await similarWork(
              input.title,
              history.map((record) => ({ id: record.id, text: `${record.title} ${record.requiredSkills.join(' ')}` }))
            )
          : undefined;
        return estimateEffort(dataset, input, 5, scores);
      }
    })
    .register({
      name: 'get_leave_schedule',
      description: 'Approved and tentative leave in the next weeks (authorized roles only; dates only).',
      access: 'READ',
      scope: 'leave:read',
      input: z.object({ weeks: z.number().int().min(1).max(26).default(2) }),
      execute: ({ dataset }, { weeks }) => {
        const start = dataset.asOfDate ?? todayIso();
        const end = addDays(start, weeks * 7);
        const entries = dataset.employees.flatMap((employee) =>
          (employee.leavePeriods ?? [])
            .filter((period) => period.startDate <= end && period.endDate >= start)
            .filter((period) => dataset.leaveScheduleAvailable || period.kind === 'MANAGER')
            .map((period) => ({
              id: period.id,
              employeeId: employee.id,
              employeeName: employee.name,
              startDate: period.startDate,
              endDate: period.endDate,
              kind: period.kind
            }))
        );
        if (!dataset.leaveScheduleAvailable) return { available: false as const, startDate: start, endDate: end, entries, holidays: [] };
        return {
          available: true as const,
          startDate: start,
          endDate: end,
          entries,
          holidays: (dataset.holidays ?? []).filter((holiday) => holiday.date >= start && holiday.date <= end)
        };
      }
    })
    .register({
      name: 'propose_assignment',
      description:
        'Post an assignment proposal (with its evaluated effect) as a Jira comment. Requires write-back and human approval.',
      access: 'WRITE',
      scope: 'team:write',
      rateLimitPerMinute: 5,
      input: z.object({ workItemId: z.string().min(1), employeeId: z.string().min(1) }),
      execute: async (context, { workItemId, employeeId }) => {
        const employee = context.dataset.employees.find((person) => person.id === employeeId);
        if (!employee) throw new ToolError('NOT_FOUND', `No team member ${employeeId}.`);
        const comparison = compareScenario(
          context.dataset,
          [{ kind: 'REASSIGN_WORK', workItemId, employeeId }],
          context.epicId
        );
        const text = `Proposed assignment of ${workItemId} to ${employee.name} (approved by ${context.approvedBy}). Planner estimate: earliest completion ${comparison.baseline.completionDate ?? 'n/a'} -> ${comparison.scenario.completionDate ?? 'n/a'}.`;
        const posted = context.writeBack ? await context.writeBack.addComment(workItemId, text) : { id: 'not-posted' };
        return { posted: Boolean(context.writeBack), commentId: posted.id, comparison };
      }
    })
    .register({
      name: 'add_jira_comment',
      description: 'Add a comment to a Jira issue. Requires write-back and human approval.',
      access: 'WRITE',
      scope: 'team:write',
      rateLimitPerMinute: 5,
      input: z.object({ workItemId: z.string().min(1), text: z.string().min(1).max(2000) }),
      execute: async (context, { workItemId, text }) => {
        if (!context.dataset.workItems.some((item) => item.id === workItemId))
          throw new ToolError('NOT_FOUND', `No work item ${workItemId}.`);
        const posted = context.writeBack ? await context.writeBack.addComment(workItemId, text) : { id: 'not-posted' };
        return { posted: Boolean(context.writeBack), commentId: posted.id };
      }
    });
}
