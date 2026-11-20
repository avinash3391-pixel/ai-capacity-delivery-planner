import type {
  EffortEstimate,
  PlanningDataset,
  Recommendation,
  RecoveryPlan,
  ScenarioComparison,
  ScenarioOperationInput,
  SkillCandidate,
  SkillFeasibility,
  TeamCapacity,
  ValidatedAssessment
} from '@planner/domain';
import {
  addDays,
  formatDisplayDate,
  formatHours,
  formatShortDate,
  resolveSkillMention,
  workingDaysBetween,
  calendarFor
} from '@planner/planning';
import { extractDates, type AgentIntent } from './intent.js';
import { renderDeliveryAssessment } from './response-renderer.js';
import { ToolError, type KnowledgeHit, type ToolContext, type ToolRegistry } from './tools.js';

export interface SpecialistOutput {
  specialist: string;
  canonical: string;
  tools: string[];
  assessment?: ValidatedAssessment;
  /** Facts-dense answers may be reworded by the composer; lists and refusals are shown as rendered. */
  rewritable: boolean;
}

interface Run {
  registry: ToolRegistry;
  context: ToolContext;
  used: string[];
}

async function call<O>(run: Run, tool: string, input: unknown = {}): Promise<O> {
  run.used.push(tool);
  return run.registry.invoke<O>(tool, input, run.context);
}

const note = (dataset: PlanningDataset) =>
  dataset.dataSource === 'MOCK'
    ? '_Illustrative mock data; not live enterprise records._'
    : '_Based on configured planning data._';

const period = (team: TeamCapacity) =>
  `${formatShortDate(team.window.startDate)}-${formatShortDate(team.window.endDate)}`;

async function delivery(run: Run, intent: Extract<AgentIntent, { type: 'DELIVERY_PLAN' | 'DELIVERY_FORECAST' }>) {
  const assessment = await call<ValidatedAssessment>(run, 'assess_delivery_date', {
    targetDate: intent.type === 'DELIVERY_PLAN' ? intent.requestedTargetDate : undefined,
    requestKind: intent.type === 'DELIVERY_FORECAST' ? 'DELIVERY_FORECAST' : 'TARGET_DATE'
  });
  let canonical = renderDeliveryAssessment(assessment);
  if (run.context.knowledge) {
    const epic = run.context.dataset.workItems.find((item) => item.id === run.context.epicId);
    const hits = await call<KnowledgeHit[]>(run, 'search_knowledge', {
      query: `release readiness policy ${epic?.title ?? ''}`.trim(),
      top: 2
    });
    if (hits.length) {
      canonical += `\n\n**Related team guidance**\n${hits.map((hit) => `- ${hit.title}${hit.url ? ` (${hit.url})` : ''}: ${hit.snippet}`).join('\n')}`;
    }
  }
  return { canonical, assessment };
}

async function capacity(run: Run) {
  const { dataset, epicId } = run.context;
  const { team, equation, feasibility } = await call<{
    team: TeamCapacity;
    equation: string;
    feasibility: SkillFeasibility;
  }>(run, 'get_team_capacity');
  const pooled =
    team.pooledGapHours < 0
      ? `${formatHours(-team.pooledGapHours)} short`
      : `${formatHours(team.pooledGapHours)} surplus`;
  const short = feasibility.groups.filter((group) => group.shortfallHours > 0);
  return [
    `**${dataset.teamName} capacity evidence**`,
    `As of: ${formatDisplayDate(dataset.asOfDate, 'not configured')}`,
    `Planning window: ${formatDisplayDate(team.window.startDate)} to ${formatDisplayDate(team.window.endDate)} (${team.window.workingDays} working days at ${formatHours(team.window.hoursPerWorkday)} per day)`,
    '',
    `- Available for epic work: **${equation}**`,
    `- ${epicId} remaining effort: **${formatHours(team.demandHours)}**`,
    `- Pooled team balance: **${pooled}**`,
    short.length
      ? `- Skill-aware shortfall: **${formatHours(feasibility.shortfallHours)}** (${short.map((group) => `${group.key} ${formatHours(group.shortfallHours)}`).join(', ')}); pooled hours from other skills cannot close it.`
      : '- Skill-aware shortfall: **0 h**; every skill group is covered by qualified people.',
    '',
    ...team.people.map(
      (person) =>
        `- ${person.employeeName}: ${formatHours(person.grossHours)} gross, ${formatHours(person.leaveHours + person.holidayHours)} leave/holidays, ${formatHours(person.overheadHours)} overhead, ${formatHours(person.otherAssignedHours)} other work, ${formatHours(person.availableForEpicHours)} for epic work`
    ),
    '',
    note(dataset)
  ].join('\n');
}

async function roster(run: Run) {
  const { dataset } = run.context;
  if (!dataset.employees.length)
    return `No team members are available for **${dataset.teamName}** in the current employee data.`;
  const { team } = await call<{ team: TeamCapacity }>(run, 'get_team_capacity');
  const rows = team.people.map((person) => {
    const employee = dataset.employees.find((entry) => entry.id === person.employeeId);
    const skills = employee?.skills.length
      ? employee.skills.map((skill) => `${skill.name} (${skill.level.toLowerCase()})`).join(', ')
      : 'No skills recorded';
    const fte = employee?.fte !== undefined && employee.fte < 1 ? `, ${employee.fte} FTE` : '';
    const free = Math.max(0, person.netCapacityHours - person.otherAssignedHours - person.epicAssignedHours);
    return `- **${person.employeeName}** — ${person.role}${fte}; ${formatHours(person.netCapacityHours)} net capacity, ${formatHours(free)} not yet assigned in ${period(team)}; ${skills}`;
  });
  return [
    `**${dataset.teamName} members**`,
    `As of: ${formatDisplayDate(dataset.asOfDate, 'not configured')}`,
    '',
    ...rows,
    '',
    note(dataset)
  ].join('\n');
}

async function skills(run: Run, message: string) {
  const { dataset } = run.context;
  const mention = resolveSkillMention(dataset, message);
  if (!mention)
    return 'I could not identify a catalogued skill in that question. Try naming a technology or capability from the current team profile.';
  const { skill, candidates } = await call<{ skill?: string; candidates: SkillCandidate[] }>(
    run,
    'find_skill_matches',
    { skill: mention }
  );
  if (!skill || !candidates.length)
    return `I could not find a team member with **${mention}** in the current skill data.`;
  const best = candidates.find((candidate) => candidate.qualifies);
  return [
    `**${skill} skill match — ${dataset.teamName}**`,
    '',
    ...candidates.map((candidate) => `- **${candidate.employeeName}** — ${candidate.reasons.join('; ')}`),
    '',
    best
      ? `Best match: **${best.employeeName}**. Validate availability before assigning this person.`
      : `No one is recorded at intermediate level or above for ${skill}; treat these as pairing or training options.`,
    '',
    note(dataset)
  ].join('\n');
}

async function recommendations(run: Run) {
  const { dataset } = run.context;
  const result = await call<{ targetDate: string; recommendations: Recommendation[]; recoveryPlan?: RecoveryPlan }>(
    run,
    'generate_recommendations'
  );
  const recovery = result.recoveryPlan;
  const completion = (date?: string) => (date ? formatDisplayDate(date) : 'not calculable');
  const lines = [`**Recommended recovery options — ${dataset.teamName}**`, ''];
  if (recovery) {
    lines.push(
      `**Recovery plan** (evaluated together; ${recovery.meetsTarget ? 'meets' : 'does not meet'} the ${formatShortDate(result.targetDate)} target):`,
      ...recovery.recommendationIds.map(
        (id, index) => `${index + 1}. ${result.recommendations.find((entry) => entry.id === id)?.title ?? id}`
      ),
      `Combined effect: earliest completion ${completion(recovery.effect.completionBefore)} -> ${completion(recovery.effect.completionAfter)}; skill shortfall ${formatHours(recovery.effect.shortfallBeforeHours)} -> ${formatHours(recovery.effect.shortfallAfterHours)}.`,
      ''
    );
  } else if (!result.recommendations.length) {
    lines.push('No action is needed: the current plan meets the target with the recorded data.', '');
  }
  if (result.recommendations.length) {
    lines.push(
      'Each option below is evaluated on its own. They are alternatives for manager review, not automatic or cumulative assignments.',
      '',
      ...result.recommendations.map(
        (entry, index) =>
          `${index + 1}. **${entry.title}**\n   Why: ${entry.rationale}\n   Effect: ${entry.impact}\n   Trade-off: ${entry.tradeOff}`
      ),
      ''
    );
  }
  lines.push(note(dataset));
  return lines.join('\n');
}

async function leave(run: Run, weeks: number) {
  const { dataset } = run.context;
  const schedule = await call<{
    available: boolean;
    startDate?: string;
    endDate?: string;
    entries: { employeeName: string; startDate: string; endDate: string }[];
    holidays: { name: string; date: string }[];
  }>(run, 'get_leave_schedule', { weeks });
  if (!schedule.available || !schedule.startDate || !schedule.endDate) {
    return 'Employee-specific leave schedules are not connected for this data source, so I can’t reliably identify who is on leave.';
  }
  const heading = `${dataset.dataSource === 'MOCK' ? 'Sample leave schedule' : 'Leave schedule'} (${formatDisplayDate(schedule.startDate)} to ${formatDisplayDate(schedule.endDate)})`;
  const rows = [
    ...schedule.entries.map(
      (entry) =>
        `- **${entry.employeeName}** — ${formatShortDate(entry.startDate)} to ${formatShortDate(entry.endDate)}`
    ),
    ...schedule.holidays.map((holiday) => `- **${holiday.name}** — ${formatShortDate(holiday.date)} (holiday)`)
  ];
  if (!rows.length) return `**${heading}**\n\nNo team members are marked as on leave in this period.`;
  const disclaimer =
    dataset.dataSource === 'MOCK'
      ? '_These are illustrative mock dates, not actual employee leave records._'
      : '_Leave dates come from the configured absence source._';
  return [`**${heading}**`, '', ...rows, '', disclaimer].join('\n');
}

async function sprint(run: Run) {
  const { dataset } = run.context;
  if (!dataset.currentSprintName) {
    return `I interpret bandwidth as current-sprint scope, not annual capacity. The current sprint is not configured for ${dataset.teamName}, so I can’t identify sprint work yet. Configure JIRA_CURRENT_SPRINT_NAME and the Jira sprint field to enable this view.`;
  }
  const workload = await call<{
    assignments: {
      assignee: string;
      remainingHours: number;
      items: { id: string; title: string; remainingHours: number }[];
    }[];
  }>(run, 'get_sprint_workload');
  if (!workload.assignments.length) {
    return `**Current sprint bandwidth — ${dataset.currentSprintName}**\n\nNo open work items for this sprint were found in the current data. This view is scoped to the current sprint, not annual capacity.`;
  }
  return [
    `**Current sprint bandwidth — ${dataset.currentSprintName}**`,
    '',
    ...workload.assignments.map(
      (entry) =>
        `- **${entry.assignee}** — ${formatHours(entry.remainingHours)} remaining across: ${entry.items.map((item) => `${item.id} (${item.title}, ${formatHours(item.remainingHours)} remaining)`).join('; ')}`
    ),
    '',
    'This is the remaining work assigned in the current sprint, not annual capacity or an estimate of unallocated availability.',
    dataset.dataSource === 'MOCK'
      ? '_Illustrative mock sprint data; not a live Jira feed._'
      : '_Based on open Jira items tagged with the configured current sprint._'
  ].join('\n');
}

async function work(run: Run, filter: 'ALL' | 'BUGS' | 'CARRY_OVER' | 'UNASSIGNED') {
  const { dataset } = run.context;
  const items = await call<
    {
      id: string;
      type: string;
      status: string;
      title: string;
      description?: string;
      sprintName?: string;
      carryOverCount?: number;
      isCarryOver?: boolean;
      remainingHours: number;
      targetDate: string;
      assignee: string;
    }[]
  >(run, 'list_work_items', { filter });
  const heading = {
    ALL: 'Current work overview',
    BUGS: 'Open bugs',
    CARRY_OVER: 'Open sprint carry-over',
    UNASSIGNED: 'Open unassigned tasks'
  }[filter];
  if (!items.length)
    return `**${heading} — ${dataset.teamName}**\n\nNo matching open work items were found in the current data.`;
  const rows = items.map((item) => {
    const details = [
      item.description,
      item.sprintName ? `Sprint: ${item.sprintName}` : undefined,
      item.carryOverCount
        ? `Carried over ${item.carryOverCount} sprint(s)`
        : item.isCarryOver
          ? 'Carried over from a previous sprint'
          : undefined,
      item.remainingHours ? `${formatHours(item.remainingHours)} remaining` : undefined,
      item.targetDate !== 'unknown' ? `Target ${formatShortDate(item.targetDate)}` : undefined
    ].filter(Boolean);
    return `- **${item.assignee}** — **${item.id}** (${item.type}, ${item.status}): ${item.title}${details.length ? `\n  ${details.join(' · ')}` : ''}`;
  });
  const disclaimer =
    dataset.dataSource === 'MOCK'
      ? '_Sample work-item data for demonstration; not a live Jira feed._'
      : '_Work items are from the configured Jira query; sprint and carry-over details depend on the configured Jira fields._';
  return [`**${heading} — ${dataset.teamName}**`, '', ...rows, '', disclaimer].join('\n');
}

/** Deterministic what-if parsing for common phrasings; the supervisor model handles the rest. */
export function parseScenario(dataset: PlanningDataset, text: string, referenceDate: Date): ScenarioOperationInput[] {
  const lower = text.toLowerCase();
  const operations: ScenarioOperationInput[] = [];
  const person = dataset.employees.find((employee) => lower.includes(employee.name.toLowerCase()));
  const itemIds = [...text.matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/g)]
    .map((match) => match[0])
    .filter((id) => dataset.workItems.some((item) => item.id === id));
  const dates = extractDates(text, referenceDate);

  if (person && /\b(leave|vacation|off|out|sick|unavailable)\b/.test(lower) && dates.length) {
    operations.push({ kind: 'ADD_LEAVE', employeeId: person.id, startDate: dates[0], endDate: dates[1] ?? dates[0] });
  } else if (person && /\b(leaves|quits|resigns|leaves the team|moves to another team)\b/.test(lower)) {
    operations.push({ kind: 'REMOVE_PERSON', employeeId: person.id });
  }
  if (/\b(defer|postpone|drop|descope|move out)\b/.test(lower)) {
    for (const id of itemIds) operations.push({ kind: 'DEFER_WORK', workItemId: id });
  }
  const reassign = text.match(/\breassign\s+([A-Z][A-Z0-9]+-\d+)\s+to\s+(.+?)(?:[.?!]|$)/i);
  if (reassign) {
    const target = dataset.employees.find((employee) =>
      reassign[2].toLowerCase().includes(employee.name.toLowerCase())
    );
    if (target)
      operations.push({ kind: 'REASSIGN_WORK', workItemId: reassign[1].toUpperCase(), employeeId: target.id });
  }
  const slip = lower.match(/\b(?:slips?|is delayed|delayed|late) by (\d{1,3}) (?:calendar )?days?\b/);
  const dependency = dataset.dependencies.find(
    (entry) => lower.includes(entry.name.toLowerCase()) || lower.includes(entry.id.toLowerCase())
  );
  if (slip && dependency)
    operations.push({ kind: 'SHIFT_DEPENDENCY', dependencyId: dependency.id, days: Number(slip[1]) });
  const add = lower.match(
    /\badd (?:a |an |one |(\d+) )?(?:temporary |contract )?(.+?) (?:engineer|developer|person|contractor)s?(?: for (\d{1,3}) (?:working )?(days?|weeks?))?\b/
  );
  if (add) {
    const skill = resolveSkillMention(dataset, add[2]);
    if (skill) {
      const count = Number(add[1] ?? 1);
      const span = add[3] ? Number(add[3]) * (add[4]?.startsWith('week') ? 5 : 1) : 10;
      const start = dataset.asOfDate ?? referenceDate.toISOString().slice(0, 10);
      const days = workingDaysBetween(start, addDays(start, 400), calendarFor(dataset));
      for (let index = 0; index < Math.min(count, 5); index++) {
        operations.push({
          kind: 'ADD_TEMPORARY_CAPACITY',
          name: `Temporary ${skill} engineer${count > 1 ? ` ${index + 1}` : ''}`,
          skills: [{ name: skill, level: 'INTERMEDIATE' }],
          startDate: start,
          endDate: days[Math.min(span, days.length) - 1] ?? start
        });
      }
    }
  }
  return operations;
}

export function renderScenario(dataset: PlanningDataset, comparison: ScenarioComparison): string {
  const { baseline, scenario } = comparison;
  const completion = (date?: string) => (date ? formatDisplayDate(date) : 'not calculable');
  const shift =
    comparison.completionShiftDays === undefined
      ? ''
      : comparison.completionShiftDays === 0
        ? ' (no change)'
        : ` (${comparison.completionShiftDays > 0 ? `${comparison.completionShiftDays} calendar day(s) later` : `${-comparison.completionShiftDays} calendar day(s) earlier`})`;
  return [
    `**What-if scenario — ${dataset.teamName}**`,
    ...comparison.operations.map((operation) => `- ${operation}`),
    '',
    `- Earliest completion: ${completion(baseline.completionDate)} -> ${completion(scenario.completionDate)}${shift}`,
    `- Skill-aware shortfall: ${formatHours(baseline.shortfallHours)} -> ${formatHours(scenario.shortfallHours)}`,
    `- Available for epic work: ${formatHours(baseline.availableHours)} -> ${formatHours(scenario.availableHours)}`,
    `- Meets the target: ${baseline.meetsTarget ? 'yes' : 'no'} -> ${scenario.meetsTarget ? 'yes' : 'no'}`,
    `- High-severity risks: ${baseline.highRisks} -> ${scenario.highRisks}`,
    '',
    '_What-if analysis only; no plan or source system was changed._',
    note(dataset)
  ].join('\n');
}

async function scenario(run: Run, operations: ScenarioOperationInput[]) {
  const comparison = await call<ScenarioComparison>(run, 'simulate_scenario', { operations });
  return renderScenario(run.context.dataset, comparison);
}

async function estimate(run: Run, title: string) {
  const { dataset } = run.context;
  const skill = resolveSkillMention(dataset, title);
  const result = await call<EffortEstimate>(run, 'estimate_effort', { title, requiredSkills: skill ? [skill] : [] });
  const evidence = result.evidence.map(
    (entry) =>
      `- ${entry.id} ${entry.title}: estimated ${formatHours(entry.estimateHours)}, actual ${formatHours(entry.actualHours)} (similarity ${entry.similarity})`
  );
  if (result.status !== 'OK') {
    return [
      `**Effort estimate — ${title}**`,
      '',
      `Not enough similar completed work to estimate (${result.sampleSize} match${result.sampleSize === 1 ? '' : 'es'}; at least 3 are needed).`,
      ...evidence,
      '',
      'Ask the team for a bottom-up estimate, or add the skills and a short description.'
    ].join('\n');
  }
  return [
    `**Effort estimate — ${title}**`,
    '',
    `- Likely range: ${formatHours(result.p25Hours ?? 0)} to ${formatHours(result.p75Hours ?? 0)} (median ${formatHours(result.p50Hours ?? 0)}), from ${result.sampleSize} similar completed items:`,
    ...evidence,
    '',
    '_Range from similar past work, not a commitment; confirm with the people doing the work._',
    note(dataset)
  ].join('\n');
}

async function knowledge(run: Run, query: string) {
  const hits = await call<KnowledgeHit[]>(run, 'search_knowledge', { query, top: 5 });
  if (!hits.length) {
    return 'No indexed team documents match that question, or the knowledge base is not connected for this environment.';
  }
  return [
    '**From team documents** (supporting context; planning numbers always come from the planning engine)',
    '',
    ...hits.map((hit, index) => `${index + 1}. **${hit.title}**${hit.url ? ` (${hit.url})` : ''}\n   ${hit.snippet}`),
    '',
    `_Sources: ${hits.map((hit) => `[${hit.source}] ${hit.title}`).join('; ')}_`
  ].join('\n');
}

async function dataHealth(run: Run) {
  const freshness = await call<{
    asOfDate?: string;
    dataSource?: string;
    sourceTimestamps: Record<string, string | undefined>;
    sourceHealth: Record<string, { status: string; message?: string }>;
  }>(run, 'get_data_freshness');
  const sources = Object.entries(freshness.sourceTimestamps).map(
    ([source, at]) => `- ${source}: refreshed ${at ?? 'never'}`
  );
  const health = Object.entries(freshness.sourceHealth).map(
    ([source, entry]) => `- ${source}: ${entry.status.toLowerCase()}${entry.message ? ` (${entry.message})` : ''}`
  );
  return [
    '**Data status**',
    `- As of: ${formatDisplayDate(freshness.asOfDate, 'not configured')}`,
    `- Mode: ${freshness.dataSource === 'MOCK' ? 'mock snapshot' : 'live sources'}`,
    ...sources,
    ...(health.length ? ['', '**Source health**', ...health] : [])
  ].join('\n');
}

const toolErrorMessage = (error: ToolError) =>
  error.code === 'FORBIDDEN'
    ? `You don't have access to that information: ${error.message}`
    : error.code === 'RATE_LIMITED'
      ? error.message
      : `I couldn't complete that request: ${error.message}`;

export async function runSpecialists(
  intent: AgentIntent,
  message: string,
  registry: ToolRegistry,
  context: ToolContext,
  options: { scenarioOperations?: ScenarioOperationInput[]; referenceDate: Date }
): Promise<SpecialistOutput> {
  const run: Run = { registry, context, used: [] };
  const done = (
    specialist: string,
    canonical: string,
    rewritable = false,
    assessment?: ValidatedAssessment
  ): SpecialistOutput => ({
    specialist,
    canonical,
    tools: run.used,
    assessment,
    rewritable
  });
  try {
    switch (intent.type) {
      case 'DELIVERY_PLAN':
      case 'DELIVERY_FORECAST': {
        const result = await delivery(run, intent);
        return done(
          intent.type === 'DELIVERY_FORECAST' ? 'forecast' : 'dependency-risk',
          `${result.canonical}\n\n${note(context.dataset)}`,
          true,
          result.assessment
        );
      }
      case 'CAPACITY':
        return done('capacity', await capacity(run), true);
      case 'TEAM_ROSTER':
        return done('capacity', await roster(run));
      case 'SKILL_SEARCH':
        return done('staffing', await skills(run, message));
      case 'RECOMMENDATIONS':
        return done('scenario', await recommendations(run), true);
      case 'LEAVE_QUERY':
        return done('capacity', await leave(run, intent.weeks));
      case 'SPRINT_BANDWIDTH':
        return done('capacity', await sprint(run));
      case 'WORK_OVERVIEW':
        return done('portfolio', await work(run, intent.filter));
      case 'SCENARIO': {
        const operations =
          options.scenarioOperations ?? parseScenario(context.dataset, intent.text, options.referenceDate);
        if (!operations.length) {
          return done(
            'scenario',
            'I could not turn that into a what-if scenario. Try, for example: "What if Resource B is on leave from Dec 1 to Dec 5?", "What if we defer TASK-3?" or "What if we add a React Native engineer for 10 days?"'
          );
        }
        return done('scenario', await scenario(run, operations), true);
      }
      case 'ESTIMATE':
        return done('forecast', await estimate(run, intent.title));
      case 'KNOWLEDGE':
        return done('knowledge', await knowledge(run, intent.query));
      case 'DATA_HEALTH':
        return done('data-quality', await dataHealth(run));
      case 'CLARIFY':
        return done('supervisor', intent.question);
      case 'WRITE_ACTION':
      case 'HELP':
        return done('supervisor', '');
    }
  } catch (error) {
    if (error instanceof ToolError) return done('supervisor', toolErrorMessage(error));
    throw error;
  }
}

export function helpText(): string {
  return [
    '**AI Capacity & Delivery Planner**',
    '',
    'Try asking:',
    '- Can we deliver POFC Mobile by December 17?',
    '- When can we deliver the POFC app?',
    '- Show team capacity.',
    '- Who has React Native experience?',
    '- What if Resource B is on leave from Dec 1 to Dec 5?',
    '- How long would it take to build Java service validation?',
    '- Who is working on what?',
    '- What is our bandwidth for the current sprint?',
    '- List tasks that are unassigned.',
    '- Show bugs or sprint carry-over.',
    '- Recommend the best recovery plan.',
    '- How fresh is the data?'
  ].join('\n');
}
