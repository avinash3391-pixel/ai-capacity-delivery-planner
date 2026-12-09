import type {
  EffortEstimate,
  Employee,
  ManagerAction,
  ManagerEditOperation,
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
  roundHours,
  workingDaysBetween,
  calendarFor,
  type SprintEstimate
} from '@planner/planning';
import { extractDates, type AgentIntent } from './intent.js';
import { renderDeliveryAssessment } from './response-renderer.js';
import { canUse, ToolError, type KnowledgeHit, type ToolContext, type ToolRegistry } from './tools.js';

export type ReplyTone = 'neutral' | 'positive' | 'warning' | 'danger';

export interface ReplyKpi {
  label: string;
  value: string;
  detail?: string;
  tone?: ReplyTone;
}

/** A button that submits a planner-only manager edit; the server re-validates it. */
export interface ReplyCellAction {
  label: string;
  request: ManagerAction;
  destructive?: boolean;
}

export interface ReplyTableCell {
  text: string;
  jiraKey?: string;
  url?: string;
  action?: ReplyCellAction;
}

export interface ReplyTable {
  title: string;
  columns: string[];
  rows: ReplyTableCell[][];
}

export interface ReplyChartPoint {
  label: string;
  value: number;
  tone?: ReplyTone;
}

export type ReplyChart =
  | { kind: 'bar'; title: string; unit: string; points: ReplyChartPoint[] }
  | { kind: 'stacked'; title: string; unit: string; series: string[]; rows: { label: string; values: number[] }[] }
  | { kind: 'gauge'; title: string; value: number; max: number; unit: string; tone?: ReplyTone };

export interface ReplyFormField {
  name: string;
  label: string;
  type: 'date' | 'number' | 'text' | 'choice';
  required?: boolean;
  value?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  choices?: { value: string; label: string }[];
}

/** An editable form; submitting sends { kind, ...fixed, ...field values } as a manager edit. */
export interface ReplyForm {
  id: string;
  title: string;
  description?: string;
  submitLabel: string;
  kind: ManagerEditOperation['kind'];
  fixed?: Record<string, string>;
  fields: ReplyFormField[];
}

export interface ReplyPresentation {
  title?: string;
  status?: { label: string; detail?: string; tone?: ReplyTone };
  freshness?: { label: string; detail?: string };
  kpis?: ReplyKpi[];
  charts?: ReplyChart[];
  tables?: ReplyTable[];
  forms?: ReplyForm[];
  note?: string;
}

export interface ReplyEdit {
  summary: string;
  undoToken?: string;
  undone?: boolean;
}

export interface SpecialistOutput {
  specialist: string;
  canonical: string;
  tools: string[];
  assessment?: ValidatedAssessment;
  sprintEstimate?: SprintEstimate;
  presentation?: ReplyPresentation;
  edit?: ReplyEdit;
  /** Facts-dense answers may be reworded by the composer; lists and refusals are shown as rendered. */
  rewritable: boolean;
}

/** Adds Jira browse links to issue-key cells; only http(s) Jira sites are linked. */
export function withIssueLinks(
  presentation: ReplyPresentation | undefined,
  jiraBaseUrl: string | undefined
): ReplyPresentation | undefined {
  if (!presentation?.tables?.length || !jiraBaseUrl) return presentation;
  let protocol: string;
  try {
    protocol = new URL(jiraBaseUrl).protocol;
  } catch {
    return presentation;
  }
  if (protocol !== 'https:' && protocol !== 'http:') return presentation;
  const root = jiraBaseUrl.replace(/\/+$/, '');
  return {
    ...presentation,
    tables: presentation.tables.map((table) => ({
      ...table,
      rows: table.rows.map((row) =>
        row.map((cell) => (cell.jiraKey ? { ...cell, url: `${root}/browse/${encodeURIComponent(cell.jiraKey)}` } : cell))
      )
    }))
  };
}

export interface EditingOptions {
  /** Everyone the connectors know, including people from other teams. */
  directory: Employee[];
}

const person = (employee: Employee, teamId: string) =>
  `${employee.name} — ${employee.role}${employee.teamId !== teamId ? ` (${employee.teamId})` : ''}`;

export function memberForm(kind: 'INCLUDE_MEMBER' | 'EXCLUDE_MEMBER' | 'REVERT_MEMBER', people: Employee[], teamId: string): ReplyForm {
  const copy = {
    INCLUDE_MEMBER: { title: 'Add a team member', submit: 'Add to plan', label: 'Person (including other teams)' },
    EXCLUDE_MEMBER: { title: 'Remove a team member', submit: 'Remove from plan', label: 'Team member' },
    REVERT_MEMBER: { title: 'Revert a roster change', submit: 'Revert change', label: 'Person' }
  }[kind];
  return {
    id: kind.toLowerCase(),
    title: copy.title,
    description: 'Changes only this planning team; the source roster in Workday or Jira is unchanged.',
    submitLabel: copy.submit,
    kind,
    fields: [
      {
        name: 'employeeId',
        label: copy.label,
        type: 'choice',
        required: true,
        choices: people.map((employee) => ({ value: employee.id, label: person(employee, teamId) }))
      }
    ]
  };
}

export function leaveForm(
  people: Employee[],
  prefill: { employeeId?: string; startDate?: string; endDate?: string; hoursPerDay?: number } = {}
): ReplyForm {
  return {
    id: 'save_leave',
    title: 'Record leave not yet in Workday',
    description: 'Planner-only leave; it is reconciled automatically when Workday reports it.',
    submitLabel: 'Save leave',
    kind: 'SAVE_LEAVE',
    fields: [
      {
        name: 'employeeId',
        label: 'Team member',
        type: 'choice',
        required: true,
        value: prefill.employeeId,
        choices: people.map((employee) => ({ value: employee.id, label: employee.name }))
      },
      { name: 'startDate', label: 'Start date', type: 'date', required: true, value: prefill.startDate },
      { name: 'endDate', label: 'End date', type: 'date', value: prefill.endDate, placeholder: 'Same as start date' },
      {
        name: 'hoursPerDay',
        label: 'Hours per day',
        type: 'number',
        min: 0.5,
        max: 24,
        value: prefill.hoursPerDay?.toString(),
        placeholder: 'Full day'
      }
    ]
  };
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
    : dataset.dataSource === 'HYBRID'
      ? '_Live Jira work; roles, skills, capacity and leave are simulated until Workday is connected._'
      : '_Based on configured planning data._';

const presentationFreshness = (dataset: PlanningDataset) => ({
  label:
    dataset.dataSource === 'HYBRID'
      ? 'Live Jira + simulated profiles'
      : dataset.dataSource === 'MOCK'
        ? 'Illustrative mock snapshot'
        : 'Configured planning data',
  detail: `As of ${formatDisplayDate(dataset.asOfDate)}`
});

const period = (team: TeamCapacity) =>
  `${formatShortDate(team.window.startDate)}-${formatShortDate(team.window.endDate)}`;

const bandwidthChart = (team: TeamCapacity): ReplyChart => ({
  kind: 'stacked',
  title: `Member bandwidth, ${period(team)} (h)`,
  unit: 'h',
  series: ['Assigned work', 'Unassigned capacity'],
  rows: team.people.map((member) => {
    const assigned = roundHours(member.otherAssignedHours + member.epicAssignedHours);
    return { label: member.employeeName, values: [assigned, roundHours(Math.max(0, member.netCapacityHours - assigned))] };
  })
});

const canEdit = (run: Run, editing?: EditingOptions) =>
  Boolean(editing) && canUse(run.context.principal, 'team:write');

const skillText = (employee?: Employee) =>
  employee?.skills.length
    ? employee.skills
        .map((skill) => `${skill.name} (${skill.level.toLowerCase()}${skill.source === 'SIMULATED' ? ', simulated' : ''})`)
        .join(', ')
    : 'No skills recorded';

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
  const progressItems = assessment.evidence.plan.schedule?.items.filter((item) => item.isEpicWork) ?? [];
  const completion = assessment.evidence.schedule.earliestCompletionDate;
  const target = assessment.evidence.plan.targetDate;
  const workItemOf = (id: string) => run.context.dataset.workItems.find((entry) => entry.id === id);
  const effort = progressItems.reduce(
    (total, item) => {
      const workItem = workItemOf(item.workItemId);
      const remaining = workItem?.remainingHours ?? item.scheduledHours + item.unscheduledHours;
      return {
        estimate: total.estimate + Math.max(workItem?.estimateHours ?? 0, remaining),
        remaining: total.remaining + remaining
      };
    },
    { estimate: 0, remaining: 0 }
  );
  const charts: ReplyChart[] = [
    ...(effort.estimate > 0
      ? [
          {
            kind: 'gauge' as const,
            title: 'Epic effort complete',
            value: Math.round(((effort.estimate - effort.remaining) / effort.estimate) * 100),
            max: 100,
            unit: '%',
            tone: assessment.verdict === 'FEASIBLE' ? ('positive' as const) : ('warning' as const)
          }
        ]
      : []),
    {
      kind: 'bar',
      title: 'Capacity vs. remaining effort (h)',
      unit: 'h',
      points: [
        { label: 'Available', value: assessment.evidence.capacity.availableHours, tone: 'positive' },
        {
          label: 'Required',
          value: assessment.evidence.capacity.requiredHours,
          tone: assessment.evidence.capacity.requiredHours > assessment.evidence.capacity.availableHours ? 'danger' : 'neutral'
        },
        ...(assessment.evidence.capacity.skillShortfallHours > 0
          ? [{ label: 'Skill gap', value: assessment.evidence.capacity.skillShortfallHours, tone: 'danger' as const }]
          : [])
      ]
    }
  ];
  const presentation: ReplyPresentation = {
    title: 'Delivery progress',
    kpis: [
      { label: 'Decision', value: assessment.verdict.replaceAll('_', ' '), tone: assessment.verdict === 'FEASIBLE' ? 'positive' : assessment.verdict === 'NOT_ENOUGH_DATA' ? 'neutral' : 'warning' },
      { label: 'Target', value: target === 'unknown' ? 'Not set' : formatShortDate(target) },
      { label: 'Earliest completion', value: completion ? formatShortDate(completion) : 'Not calculable', tone: completion && target !== 'unknown' && completion > target ? 'danger' : 'positive' },
      { label: 'Available capacity', value: formatHours(assessment.evidence.capacity.availableHours), detail: `${formatHours(assessment.evidence.capacity.requiredHours)} required` },
      { label: 'Skill gap', value: formatHours(assessment.evidence.capacity.skillShortfallHours), tone: assessment.evidence.capacity.skillShortfallHours > 0 ? 'danger' : 'positive' },
      { label: 'Plan health', value: `${assessment.evidence.plan.healthScore}/100`, tone: assessment.evidence.plan.healthScore >= 80 ? 'positive' : assessment.evidence.plan.healthScore >= 60 ? 'warning' : 'danger' }
    ],
    charts,
    tables: progressItems.length
      ? [
          {
            title: 'Work progress',
            columns: ['Key', 'Owner', 'Status', 'Progress', 'Remaining', 'Target'],
            rows: progressItems.map((item) => {
              const workItem = workItemOf(item.workItemId);
              const remaining = workItem?.remainingHours ?? item.scheduledHours + item.unscheduledHours;
              const estimate = Math.max(workItem?.estimateHours ?? 0, remaining);
              const progress = estimate > 0 ? Math.round(((estimate - remaining) / estimate) * 100) : 0;
              return [
                { text: item.workItemId, jiraKey: item.workItemId },
                { text: item.employeeName ?? 'Unassigned' },
                { text: workItem?.statusName ?? workItem?.status ?? 'Unknown' },
                { text: `${progress}%` },
                { text: formatHours(remaining) },
                { text: item.targetDate === 'unknown' ? 'Not set' : formatShortDate(item.targetDate) }
              ];
            })
          }
        ]
      : undefined,
    note: run.context.dataset.dataSource === 'HYBRID' ? 'Live Jira progress with mock capacity fallback.' : undefined
  };
  return { canonical, assessment, presentation };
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
  const canonical = [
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
  const presentation: ReplyPresentation = {
    title: 'Team capacity and bandwidth',
    status: {
      label: feasibility.shortfallHours ? 'Skill constraint detected' : 'Skill coverage complete',
      detail: feasibility.shortfallHours
        ? `${formatHours(feasibility.shortfallHours)} cannot be covered by recorded qualified capacity.`
        : 'Recorded qualified capacity covers the current demand.',
      tone: feasibility.shortfallHours ? 'warning' : 'positive'
    },
    freshness: presentationFreshness(dataset),
    kpis: [
      { label: 'Available', value: formatHours(team.totals.availableForEpicHours), tone: 'positive' },
      { label: 'Required', value: formatHours(team.demandHours) },
      { label: 'Balance', value: pooled, tone: team.pooledGapHours < 0 ? 'danger' : 'positive' },
      { label: 'Skill gap', value: formatHours(feasibility.shortfallHours), tone: feasibility.shortfallHours > 0 ? 'danger' : 'positive' }
    ],
    charts: [bandwidthChart(team)],
    tables: [
      {
        title: 'Member bandwidth',
        columns: ['Member', 'Gross', 'Leave/Holiday', 'Overhead', 'Other work', 'Available'],
        rows: team.people.map((person) => [
          { text: person.employeeName },
          { text: formatHours(person.grossHours) },
          { text: formatHours(person.leaveHours + person.holidayHours) },
          { text: formatHours(person.overheadHours) },
          { text: formatHours(person.otherAssignedHours) },
          { text: formatHours(person.availableForEpicHours) }
        ])
      },
      {
        title: 'Skill coverage',
        columns: ['Skill group', 'Needed', 'Qualified people', 'Allocated', 'Gap', 'Work'],
        rows: feasibility.groups.length
          ? feasibility.groups.map((group) => [
              { text: group.key },
              { text: formatHours(group.demandHours) },
              {
                text: group.qualifiedPeople.length
                  ? group.qualifiedPeople
                      .map((person) => `${person.employeeName} (${formatHours(person.allocatedHours)}/${formatHours(person.supplyHours)})`)
                      .join(', ')
                  : 'None at intermediate level'
              },
              { text: formatHours(group.allocatedHours) },
              { text: group.shortfallHours ? `${formatHours(group.shortfallHours)} short` : 'Covered' },
              { text: group.workItemIds.join(', ') }
            ])
          : [[
              { text: 'No skill demand configured' },
              { text: '0 h' },
              { text: 'Add required skills to work items' },
              { text: '0 h' },
              { text: 'Not assessed' },
              { text: 'No work items' }
            ]]
      }
    ],
    note: note(dataset).replaceAll('_', '')
  };
  return { canonical, presentation };
}

async function roster(run: Run, editing?: EditingOptions) {
  const { dataset } = run.context;
  const editable = canEdit(run, editing);
  const addable = (editing?.directory ?? []).filter(
    (candidate) => !dataset.employees.some((employee) => employee.id === candidate.id)
  );
  const forms = editable
    ? [...(addable.length ? [memberForm('INCLUDE_MEMBER', addable, dataset.teamId)] : []), ...(dataset.employees.length ? [leaveForm(dataset.employees)] : [])]
    : undefined;
  if (!dataset.employees.length)
    return {
      canonical: `No team members are available for **${dataset.teamName}** in the current employee data.`,
      presentation: forms?.length ? { title: 'Team roster', forms } : undefined
    };
  const { team } = await call<{ team: TeamCapacity }>(run, 'get_team_capacity');
  const rows = team.people.map((person) => {
    const employee = dataset.employees.find((entry) => entry.id === person.employeeId);
    const skills = skillText(employee);
    const fte = employee?.fte !== undefined && employee.fte < 1 ? `, ${employee.fte} FTE` : '';
    const free = Math.max(0, person.netCapacityHours - person.otherAssignedHours - person.epicAssignedHours);
    return `- **${person.employeeName}** — ${person.role}${fte}; ${formatHours(person.netCapacityHours)} net capacity, ${formatHours(free)} not yet assigned in ${period(team)}; ${skills}`;
  });
  const canonical = [
    `**${dataset.teamName} members**`,
    `As of: ${formatDisplayDate(dataset.asOfDate, 'not configured')}`,
    '',
    ...rows,
    '',
    note(dataset)
  ].join('\n');
  const presentation: ReplyPresentation = {
    title: 'Team roster and bandwidth',
    kpis: [
      { label: 'Team members', value: String(team.people.length) },
      { label: 'Net capacity', value: formatHours(team.totals.netCapacityHours) },
      { label: 'Available', value: formatHours(team.totals.availableForEpicHours), tone: 'positive' }
    ],
    charts: [bandwidthChart(team)],
    tables: [
      {
        title: 'Team members',
        columns: ['Member', 'Role', 'Skills', 'Net', 'Other work', 'Available', ...(editable ? ['Action'] : [])],
        rows: team.people.map((person) => {
          const employee = dataset.employees.find((entry) => entry.id === person.employeeId);
          return [
            { text: person.employeeName },
            { text: person.role },
            { text: skillText(employee) },
            { text: formatHours(person.netCapacityHours) },
            { text: formatHours(person.otherAssignedHours) },
            { text: formatHours(person.availableForEpicHours) },
            ...(editable
              ? [
                  {
                    text: 'Remove',
                    action: {
                      label: `Remove ${person.employeeName}`,
                      request: { kind: 'EXCLUDE_MEMBER' as const, employeeId: person.employeeId },
                      destructive: true
                    }
                  }
                ]
              : [])
          ];
        })
      }
    ],
    forms,
    note: note(dataset).replaceAll('_', '')
  };
  return { canonical, presentation };
}

async function skills(run: Run, message: string) {
  const { dataset } = run.context;
  const mention = resolveSkillMention(dataset, message);
  if (!mention)
    return {
      canonical:
        'I could not identify a catalogued skill in that question. Try naming a technology or capability from the current team profile.'
    };
  const { skill, candidates } = await call<{ skill?: string; candidates: SkillCandidate[] }>(
    run,
    'find_skill_matches',
    { skill: mention }
  );
  if (!skill || !candidates.length)
    return { canonical: `I could not find a team member with **${mention}** in the current skill data.` };
  const best = candidates.find((candidate) => candidate.qualifies);
  const qualified = candidates.filter((candidate) => candidate.qualifies).length;
  const canonical = [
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
  const evidence = (candidate: SkillCandidate) =>
    `${candidate.source === 'SIMULATED' ? 'simulated, not validated' : candidate.source.toLowerCase().replaceAll('_', ' ')}; ${candidate.confidence.toLowerCase()} confidence`;
  const presentation: ReplyPresentation = {
    title: `${skill} skill intelligence`,
    status: {
      label: best ? 'Qualified match found' : 'No delivery-ready match',
      detail: qualified
        ? `${qualified} candidate${qualified === 1 ? '' : 's'} recorded at intermediate level or above.`
        : 'Current profiles support pairing or training, not independent delivery.',
      tone: best ? 'positive' : 'warning'
    },
    freshness: presentationFreshness(dataset),
    kpis: [
      { label: 'Best match', value: best?.employeeName ?? 'No delivery-ready match', tone: best ? 'positive' : 'warning' },
      { label: 'Qualified coverage', value: `${qualified} of ${candidates.length}`, detail: 'Intermediate level or above', tone: qualified ? 'positive' : 'warning' },
      {
        label: 'Available with best match',
        value: best ? formatHours(best.availableHours) : '0 h',
        detail: 'Planning window capacity, not a productivity score'
      },
      { label: 'Evidence confidence', value: best?.confidence.toLowerCase() ?? 'low', detail: best ? evidence(best) : 'No qualifying evidence' }
    ],
    charts: [
      {
        kind: 'bar',
        title: `Unallocated ${skill} capacity (h)`,
        unit: 'h',
        points: candidates.map((candidate) => ({
          label: candidate.employeeName,
          value: candidate.availableHours,
          tone: candidate.qualifies ? 'positive' : 'warning'
        }))
      }
    ],
    tables: [
      {
        title: `${skill} candidates`,
        columns: ['Candidate', 'Proficiency', 'Evidence', 'Available', 'Current work', 'Decision'],
        rows: candidates.map((candidate) => [
          { text: candidate.employeeName },
          { text: `${candidate.level.toLowerCase()} · ${candidate.yearsExperience} years` },
          { text: evidence(candidate) },
          { text: formatHours(candidate.availableHours) },
          { text: candidate.currentWorkItemId ?? 'No assignment' },
          { text: candidate.qualifies ? 'Delivery-ready' : 'Pairing / training' }
        ])
      }
    ],
    note: `${note(dataset).replaceAll('_', '')} Availability does not establish assignment feasibility.`
  };
  return { canonical, presentation };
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

const leaveSource: Record<string, string> = {
  APPROVED: 'Workday (approved)',
  TENTATIVE: 'Workday (tentative)',
  MANAGER: 'Manager (not in Workday yet)',
  SIMULATED: 'Simulated',
  ILLUSTRATIVE: 'Illustrative'
};

async function leave(run: Run, weeks: number, editing?: EditingOptions) {
  const { dataset } = run.context;
  const schedule = await call<{
    available: boolean;
    startDate?: string;
    endDate?: string;
    entries: { id?: string; employeeId: string; employeeName: string; startDate: string; endDate: string; kind?: string }[];
    holidays: { name: string; date: string }[];
  }>(run, 'get_leave_schedule', { weeks });
  const editable = canEdit(run, editing);
  const leaveTable = (title: string): ReplyTable => ({
    title,
    columns: ['Member', 'From', 'To', 'Source', ...(editable ? ['Action'] : [])],
    rows: [
      ...schedule.entries.map((entry) => [
        { text: entry.employeeName },
        { text: formatShortDate(entry.startDate) },
        { text: formatShortDate(entry.endDate) },
        { text: leaveSource[entry.kind ?? ''] ?? 'Leave record' },
        ...(editable
          ? [
              entry.kind === 'MANAGER' && entry.id
                ? {
                    text: 'Cancel',
                    action: {
                      label: `Cancel leave for ${entry.employeeName}`,
                      request: { kind: 'REVOKE_LEAVE' as const, id: entry.id },
                      destructive: true
                    }
                  }
                : { text: '—' }
            ]
          : [])
      ]),
      ...schedule.holidays.map((holiday) => [
        { text: holiday.name },
        { text: formatShortDate(holiday.date) },
        { text: formatShortDate(holiday.date) },
        { text: 'Holiday' },
        ...(editable ? [{ text: '—' }] : [])
      ])
    ]
  });
  const forms = editable && dataset.employees.length ? [leaveForm(dataset.employees)] : undefined;
  if (!schedule.available || !schedule.startDate || !schedule.endDate) {
    const unavailable =
      'Employee-specific leave schedules are not connected for this data source, so I can’t reliably identify who is on leave.';
    if (!schedule.entries.length) return { canonical: unavailable, presentation: forms ? { title: 'Leave', forms } : undefined };
    return {
      canonical: [
        unavailable,
        '',
        '**Manager-reported leave (not yet in Workday)**',
        ...schedule.entries.map(
          (entry) => `- **${entry.employeeName}** — ${formatShortDate(entry.startDate)} to ${formatShortDate(entry.endDate)}`
        )
      ].join('\n'),
      presentation: { title: 'Manager-reported leave', tables: [leaveTable('Manager-reported leave')], forms }
    };
  }
  const heading = `${dataset.dataSource === 'MOCK' ? 'Sample leave schedule' : dataset.dataSource === 'HYBRID' ? 'Mock fallback leave schedule' : 'Leave schedule'} (${formatDisplayDate(schedule.startDate)} to ${formatDisplayDate(schedule.endDate)})`;
  const rows = [
    ...schedule.entries.map(
      (entry) =>
        `- **${entry.employeeName}** — ${formatShortDate(entry.startDate)} to ${formatShortDate(entry.endDate)}`
    ),
    ...schedule.holidays.map((holiday) => `- **${holiday.name}** — ${formatShortDate(holiday.date)} (holiday)`)
  ];
  if (!rows.length)
    return {
      canonical: `**${heading}**\n\nNo team members are marked as on leave in this period.`,
      presentation: forms ? { title: 'Leave', forms } : undefined
    };
  const disclaimer =
    dataset.dataSource === 'MOCK'
      ? '_These are illustrative mock dates, not actual employee leave records._'
      : dataset.dataSource === 'HYBRID'
        ? '_Mock team leave fallback is used; Workday leave is not live._'
        : '_Leave dates come from the configured absence source._';
  return {
    canonical: [`**${heading}**`, '', ...rows, '', disclaimer].join('\n'),
    presentation: {
      title: heading,
      kpis: [
        { label: 'People on leave', value: String(new Set(schedule.entries.map((entry) => entry.employeeId)).size) },
        { label: 'Holidays', value: String(schedule.holidays.length) }
      ],
      tables: [leaveTable('Leave and holidays')],
      forms,
      note: disclaimer.replaceAll('_', '')
    }
  };
}

async function sprint(run: Run): Promise<{ canonical: string; estimate?: SprintEstimate; presentation?: ReplyPresentation }> {
  const { dataset } = run.context;
  if (!dataset.currentSprintName) {
    return {
      canonical: `I interpret bandwidth as current-sprint scope, not annual capacity. The current sprint is not configured for ${dataset.teamName}, so I can’t identify sprint work yet.`
    };
  }
  const [workload, estimate] = await Promise.all([
    call<{
      assignments: {
        assignee: string;
        remainingHours: number;
        items: { id: string; title: string; remainingHours: number }[];
      }[];
    }>(run, 'get_sprint_workload'),
    call<SprintEstimate>(run, 'estimate_sprint', { sprintName: dataset.currentSprintName })
  ]);
  if (!workload.assignments.length) {
    return {
      canonical: `**Current sprint estimate — ${dataset.currentSprintName}**\n\nNo open work items for this sprint were found in the current data.`,
      estimate
    };
  }
  const typical = estimate.estimates.p50;
  return {
    canonical: [
      `**Current sprint bandwidth — ${dataset.currentSprintName}**`,
      '',
      `- P50 effort: ${formatHours(typical.requiredHours)}`,
      `- Required working days: ${typical.requiredWorkingDays ?? 'not schedulable'}`,
      `- Expected completion: ${formatDisplayDate(typical.completionDate, 'not schedulable')}`,
      `- Skill shortfall: ${formatHours(typical.skillShortfallHours)}`,
      `- ${estimate.calibration === 'CALIBRATED' ? 'Calibrated from similar history' : 'Uncalibrated: some items lack sufficient history'}`,
      '',
      ...workload.assignments.map(
        (entry) =>
          `- **${entry.assignee}** — ${formatHours(entry.remainingHours)} configured remaining across: ${entry.items.map((item) => `${item.id} (${item.title}, ${formatHours(item.remainingHours)})`).join('; ')}`
      ),
      '',
      'This is current-sprint work, not annual capacity. The completion range schedules estimated effort against qualified-person daily capacity, not total team hours divided by team size.',
      dataset.dataSource === 'MOCK'
        ? '_Illustrative mock sprint data; not a live Jira feed._'
        : dataset.dataSource === 'HYBRID'
          ? '_Live Jira work is scheduled against simulated capacity and leave; Workday is not connected._'
          : '_Based on open Jira items tagged with the configured current sprint._'
    ].join('\n'),
    estimate,
    presentation: {
      title: `Sprint ${dataset.currentSprintName} bandwidth`,
      kpis: [
        { label: 'P50 effort', value: formatHours(typical.requiredHours) },
        { label: 'Required days', value: String(typical.requiredWorkingDays ?? 'N/A') },
        { label: 'Completion', value: formatDisplayDate(typical.completionDate, 'Not schedulable'), tone: typical.withinSprint ? 'positive' : 'warning' },
        { label: 'Skill shortfall', value: formatHours(typical.skillShortfallHours), tone: typical.skillShortfallHours > 0 ? 'danger' : 'positive' }
      ],
      charts: [
        {
          kind: 'bar',
          title: 'Sprint effort range vs. available capacity (h)',
          unit: 'h',
          points: [
            ...(['p25', 'p50', 'p75'] as const).map((key) => ({
              label: key.toUpperCase(),
              value: estimate.estimates[key].requiredHours,
              tone:
                estimate.estimates[key].requiredHours > estimate.estimates[key].availableCapacityHours
                  ? ('danger' as const)
                  : ('neutral' as const)
            })),
            { label: 'Available', value: typical.availableCapacityHours, tone: 'positive' }
          ]
        },
        {
          kind: 'bar',
          title: 'Sprint work by member (h)',
          unit: 'h',
          points: workload.assignments.map((entry) => ({ label: entry.assignee, value: roundHours(entry.remainingHours) }))
        }
      ],
      tables: [
        {
          title: 'Member workload',
          columns: ['Member', 'Remaining', 'Items'],
          rows: workload.assignments.map((entry) => [
            { text: entry.assignee },
            { text: formatHours(entry.remainingHours) },
            { text: entry.items.map((item) => `${item.id} ${item.title}`).join('; ') }
          ])
        }
      ],
      note: note(dataset).replaceAll('_', '')
    }
  };
}

interface WorkQuery {
  filter: 'ALL' | 'OPEN' | 'BUGS' | 'CARRY_OVER' | 'UNASSIGNED';
  epicId?: string;
  version?: string;
  statusName?: string;
}

async function work(run: Run, query: WorkQuery) {
  const { dataset } = run.context;
  const items = await call<
    {
      id: string;
      type: string;
      status: string;
      title: string;
      description?: string;
      sprintName?: string;
      statusName?: string;
      fixVersions?: string[];
      parentWorkItemId?: string;
      carryOverCount?: number;
      isCarryOver?: boolean;
      remainingHours: number;
      targetDate: string;
      assignee: string;
    }[]
  >(run, 'list_work_items', query);
  const heading = {
    ALL: 'Current work overview',
    OPEN: 'Open Jira items',
    BUGS: 'Open bugs',
    CARRY_OVER: 'Open sprint carry-over',
    UNASSIGNED: 'Open unassigned tasks'
  }[query.filter];
  const scope = [
    query.statusName ? `status ${query.statusName}` : undefined,
    query.epicId ? `epic ${query.epicId}` : undefined,
    query.version ? `version ${query.version}` : undefined
  ].filter(Boolean);
  if (!items.length)
    return {
      canonical: `**${heading}${scope.length ? ` (${scope.join(', ')})` : ''} — ${dataset.teamName}**\n\nNo matching open Jira items were found in the current connector scope. Try a different epic, workflow status or version.`
    };
  const rows = items.map((item) => {
    const details = [
      item.description,
      item.statusName ? `Jira status: ${item.statusName}` : undefined,
      query.epicId && item.parentWorkItemId ? `Epic: ${item.parentWorkItemId}` : undefined,
      item.fixVersions?.length ? `Version: ${item.fixVersions.join(', ')}` : undefined,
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
      : dataset.dataSource === 'HYBRID'
        ? '_Work items and Jira status/versions are live; capacity and leave use mock fallback data._'
        : '_Work items are from the configured Jira query; sprint and carry-over details depend on the configured Jira fields._';
  const canonical = [
    `**${heading}${scope.length ? ` (${scope.join(', ')})` : ''} — ${dataset.teamName}**`,
    `${items.length} matching open Jira item${items.length === 1 ? '' : 's'}.`,
    '',
    ...rows,
    '',
    disclaimer
  ].join('\n');
  const presentation: ReplyPresentation = {
    title: `${heading}${scope.length ? ` · ${scope.join(', ')}` : ''}`,
    charts: [
      {
        kind: 'bar',
        title: 'Remaining effort by assignee (h)',
        unit: 'h',
        points: [
          ...items
            .reduce((totals, item) => totals.set(item.assignee, (totals.get(item.assignee) ?? 0) + item.remainingHours), new Map<string, number>())
            .entries()
        ]
          .sort((left, right) => right[1] - left[1])
          .slice(0, 8)
          .map(([label, value]) => ({ label, value: roundHours(value), tone: label === 'Unassigned' ? ('warning' as const) : undefined }))
      }
    ],
    kpis: [
        { label: 'Open items', value: String(items.length) },
        { label: 'Remaining effort', value: formatHours(items.reduce((total, item) => total + item.remainingHours, 0)) },
        { label: 'Unassigned', value: String(items.filter((item) => item.assignee === 'Unassigned').length), tone: items.some((item) => item.assignee === 'Unassigned') ? 'warning' : 'positive' }
      ],
      tables: [
        {
          title: 'Jira work',
          columns: ['Key', 'Summary', 'Type', 'Status', 'Assignee', 'Version', 'Sprint', 'Remaining'],
          rows: items.map((item) => [
            { text: item.id, jiraKey: item.id },
            { text: item.title },
            { text: item.type },
            { text: item.statusName ?? item.status },
            { text: item.assignee },
            { text: item.fixVersions?.join(', ') || '—' },
            { text: item.sprintName || '—' },
            { text: formatHours(item.remainingHours) }
          ])
        }
    ],
    note: disclaimer.replaceAll('_', '')
  };
  return { canonical, presentation };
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
    `- Mode: ${freshness.dataSource === 'HYBRID' ? 'live Jira + mock capacity fallback' : freshness.dataSource === 'MOCK' ? 'mock snapshot' : 'live sources'}`,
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
  options: {
    scenarioOperations?: ScenarioOperationInput[];
    referenceDate: Date;
    editing?: EditingOptions;
  }
): Promise<SpecialistOutput> {
  const run: Run = { registry, context, used: [] };
  const done = (
    specialist: string,
    canonical: string,
    rewritable = false,
    assessment?: ValidatedAssessment,
    sprintEstimate?: SprintEstimate,
    presentation?: ReplyPresentation
  ): SpecialistOutput => ({
    specialist,
    canonical,
    tools: run.used,
    assessment,
    sprintEstimate,
    presentation,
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
          result.assessment,
          undefined,
          result.presentation
        );
      }
      case 'CAPACITY': {
        const result = await capacity(run);
        return done('capacity', result.canonical, true, undefined, undefined, result.presentation);
      }
      case 'TEAM_ROSTER': {
        const result = await roster(run, options.editing);
        return done('capacity', result.canonical, false, undefined, undefined, result.presentation);
      }
      case 'SKILL_SEARCH': {
        const result = await skills(run, message);
        return done('staffing', result.canonical, false, undefined, undefined, result.presentation);
      }
      case 'RECOMMENDATIONS':
        return done('scenario', await recommendations(run), true);
      case 'LEAVE_QUERY': {
        const result = await leave(run, intent.weeks, options.editing);
        return done('capacity', result.canonical, false, undefined, undefined, result.presentation);
      }
      case 'SPRINT_BANDWIDTH': {
        const result = await sprint(run);
        return done('capacity', result.canonical, false, undefined, result.estimate, result.presentation);
      }
      case 'WORK_OVERVIEW': {
        const result = await work(run, intent);
        return done('portfolio', result.canonical, false, undefined, undefined, result.presentation);
      }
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
      case 'MANAGER_EDIT':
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
    '- How fresh is the data?',
    '',
    'Managers can also change planner-only data (Jira and Workday stay unchanged; undo is available for 24 hours):',
    '- Add Resource E to my team / Remove Resource C from the team.',
    '- Resource A is on leave from Dec 1 to Dec 3 / Cancel Resource A’s leave.',
    '- Set hours per day to 7 / Set the planning window from Dec 1 to Dec 31.',
    '- Set the target date to Dec 20 / Set the current sprint to Sprint 43.',
    '- Edit planning settings / Revert planning settings / Undo.'
  ].join('\n');
}
