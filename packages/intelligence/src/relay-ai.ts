/** Relay AI: requirement breakdown (Azure AI Foundry with deterministic fallback) and a grounded planning assistant. */
import type { Requirement, Story } from '@planner/domain/relay';
import {
  deterministicBreakdownProvider,
  type BreakdownProvider,
  type RelayActor,
  type RelayService
} from '@planner/data';
import { Relay } from '@planner/planning';
import type { AppConfig } from '@planner/platform';
import { DefaultAzureCredential } from '@azure/identity';
import {
  AzurePromptShield,
  HeuristicPromptShield,
  Pseudonymizer,
  checkOutputPolicy,
  type PromptShield
} from './guardrails.js';
import { createModelSet, type ChatModel, type ModelSet } from './llm.js';

const BREAKDOWN_SYSTEM = [
  'You decompose a product requirement into engineering stories for sprint planning.',
  'Return JSON only: {"stories":[{"key":"01","title":"...","estimate":8,"skill":"Mobile","dependsOn":[],"acceptance":"..."}]}.',
  'Rules: 4 to 10 stories; keys are two-digit strings in order; estimate is whole hours between 4 and 40;',
  'skill must be one of the allowed skills; dependsOn lists earlier keys only; start with a short design story and end with testing.',
  'Size stories using the similar completed work provided. Never include people, names or dates.'
].join(' ');

/** Calls a chat model; the service validates the shape and falls back to the deterministic breakdown if it is wrong. */
export class ModelBreakdownProvider implements BreakdownProvider {
  readonly name: string;

  constructor(private readonly model: ChatModel) {
    this.name = `ai:${model.name}`;
  }

  async breakdown(
    requirement: Requirement,
    context: { skills: string[]; similar: Story[] }
  ): Promise<Relay.BreakdownStory[]> {
    const prompt = {
      requirement: {
        title: requirement.title,
        description: requirement.description,
        acceptanceCriteria: requirement.criteria
      },
      allowedSkills: [...new Set([...context.skills, 'QA'])],
      similarCompletedWork: context.similar.map((story) => ({
        title: story.title,
        skill: story.skill,
        estimateHours: story.estimate,
        actualHours: story.logged
      }))
    };
    const reply = await this.model.complete({
      json: true,
      temperature: 0.2,
      maxTokens: 1200,
      messages: [
        { role: 'system', content: BREAKDOWN_SYSTEM },
        { role: 'user', content: JSON.stringify(prompt) }
      ]
    });
    const parsed = JSON.parse(reply.content) as { stories?: Relay.BreakdownStory[] };
    return (parsed.stories ?? []).map((story) => ({
      key: String(story.key),
      title: String(story.title ?? '').trim(),
      estimate: Math.round(Number(story.estimate)),
      skill: String(story.skill ?? ''),
      dependsOn: Array.isArray(story.dependsOn) ? story.dependsOn.map(String) : [],
      acceptance: String(story.acceptance ?? '')
    }));
  }
}

export function createBreakdownProvider(config: Pick<AppConfig, 'llm'>): BreakdownProvider {
  const models = createModelSet(config.llm);
  return models ? new ModelBreakdownProvider(models.specialist) : deterministicBreakdownProvider;
}

// ---------- Grounded planning assistant ----------

export interface AssistantAnswer {
  text: string;
  /** Rows the UI renders as a table. */
  table?: { columns: string[]; rows: string[][] };
  /** A suggested next action the UI can offer as a button. */
  action?: { label: string; kind: 'navigate' | 'scenario'; target: string; payload?: Record<string, string> };
  grounded: true;
  followUps?: string[];
  priorities?: {
    severity: 'high';
    title: string;
    detail: string;
    jiraIds: string[];
  }[];
  orchestration?: {
    provider: string;
    intent: RelayAssistantIntent;
    routedBy: 'model' | 'rules';
    tools: string[];
    usedModel: boolean;
    fallbackReason?: string;
  };
}

export interface RelayConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

const RELAY_INTENTS = [
  'help',
  'capacity-exchange',
  'scenario',
  'blocked-work',
  'carryover',
  'assignments',
  'capacity',
  'requirement-breakdown',
  'approval',
  'planning',
  'delivery-forecast'
] as const;
export type RelayAssistantIntent = (typeof RELAY_INTENTS)[number];

const fmt = (iso?: string | null) =>
  iso
    ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    : '—';

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12'
};
const NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10
};

/** "Priya off 9–15 Dec", "What if Priya takes five days of leave?" → a leave interval in working days. */
export function parseLeave(
  question: string,
  members: { id: string; name: string }[],
  asOf: string,
  holidays: string[]
) {
  const lower = question.toLowerCase();
  const member = members.find((entry) => lower.includes(entry.name.toLowerCase().split(' ')[0]));
  if (!member) return undefined;
  const year = asOf.slice(0, 4);
  const date = (day: string, month: string) => {
    const mm = MONTHS[month.slice(0, 3).toLowerCase()];
    if (!mm) return undefined;
    const iso = `${Number(mm) < Number(asOf.slice(5, 7)) ? String(Number(year) + 1) : year}-${mm}-${day.padStart(2, '0')}`;
    return iso;
  };
  const range = lower.match(/(\d{1,2})\s*(?:[a-z]{3,9})?\s*(?:-|–|to|until)\s*(\d{1,2})\s+([a-z]{3,9})/);
  if (range) {
    const start = date(range[1], range[3]);
    const end = date(range[2], range[3]);
    if (start && end) return { memberId: member.id, start, end };
  }
  const count = lower.match(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:working\s+)?days?/);
  const days = count ? Number(count[1]) || NUMBERS[count[1]] || 5 : 5;
  const future = Relay.workingDates(asOf, `${Number(year) + 1}-12-31`, holidays).slice(0, days);
  return { memberId: member.id, start: future[0], end: future[future.length - 1] };
}

/** Answers planning questions from the same engine views the UI uses; it never invents numbers. */
export async function answerRelayQuestion(
  relay: RelayService,
  actor: RelayActor,
  teamId: string,
  question: string,
  sprintId?: number
): Promise<AssistantAnswer> {
  const view = await relay.workspaceView(actor, teamId);
  const ws = view.workspace;
  const sprint =
    sprintId ?? view.calendar.sprints.find((entry) => entry.end >= ws.asOf)?.id ?? view.calendar.sprints[0].id;
  const per = view.perSprint[sprint];
  const q = question.toLowerCase();
  const memberName = (id: string | null | undefined) =>
    ws.members.find((member) => member.id === id)?.name ?? 'Unassigned';
  const forecastRows = () =>
    view.schedule.forecasts.map((forecast) => {
      const req = ws.requirements.find((entry) => entry.id === forecast.id);
      return [forecast.id, req?.title ?? '', forecast.status, fmt(forecast.end), fmt(req?.target)];
    });
  if (/(how can you help|what can you do|your capabilit|help me|demo walkthrough|where.*start|what.*ask)/.test(q)) {
    const risk = view.schedule.forecasts.filter((forecast) => forecast.status === 'At risk');
    const unplanned = view.schedule.forecasts.filter(
      (forecast) => forecast.status === 'Not planned' || forecast.status === 'Needs planning'
    );
    const blocked = per.progress.rows.filter((row) => row.status === 'Blocked');
    const idle = (view.schedule.utilization[sprint] ?? []).filter((load) => load.cap > 0 && load.used === 0);
    return {
      grounded: true,
      text: [
        `I help you run ${ws.teamName} and safely share engineering capacity across teams. For Sprint ${sprint}, I currently see ${per.totals.cap}h capacity, ${per.totals.used}h scheduled, ${risk.length} at-risk requirement${risk.length === 1 ? '' : 's'}, ${blocked.length} blocked Jira item${blocked.length === 1 ? '' : 's'}, and ${idle.length} engineer${idle.length === 1 ? '' : 's'} with no scheduled work.`,
        'I use the planning engine for every number and date. I can explain alternatives and prepare a draft, but a manager reviews consequential changes before they are applied or published.'
      ].join('\n\n'),
      table: {
        columns: ['Capability', 'How I help', 'Try asking'],
        rows: [
          [
            'Execution intelligence',
            'Explain Jira progress, assignments, logged/remaining effort, blockers and carry-over.',
            'Who is working on what?'
          ],
          [
            'Requirement intelligence',
            'Turn an Aha! requirement into editable stories, subtasks, skills, dependencies and estimates.',
            `Break down ${unplanned[0]?.id ?? ws.requirements[0]?.id ?? 'AHA-101'} into stories.`
          ],
          [
            'Sprint planning',
            'Recommend qualified owners and sprints while protecting existing commitments.',
            'Build the sprint plan.'
          ],
          [
            'Delivery forecasting',
            'Calculate finish dates and explain the dependency or capacity constraint driving them.',
            `Why is ${risk[0]?.id ?? ws.requirements[0]?.id ?? 'this requirement'} ${risk.length ? 'at risk' : 'forecast to finish on that date'}?`
          ],
          [
            'Scenario planning',
            'Compare current, changed and recovery forecasts for leave, bugs, estimates and delays.',
            'What if Arjun takes five days of leave?'
          ],
          [
            'Capacity exchange',
            'Find spare qualified capacity and show the impact on both teams.',
            'Which other teams have QA capacity?'
          ],
          [
            'Resource optimization',
            'Consolidate eligible draft work to free one qualified engineer without hurting donor commitments.',
            'Can we free one engineer safely?'
          ]
        ]
      },
      action: {
        label: risk.length ? 'Review delivery risk' : 'Open sprint plan',
        kind: 'navigate',
        target: risk.length ? '/planning/forecast' : '/planning/board'
      }
    };
  }
  const targetQuestion = q.match(/\b(?:complete|deliver|finish|ship|done)\b.*?\bsprint\s+(\d{1,4})\b/);
  const requestedRequirement = ws.requirements.find((entry) => q.includes(entry.id.toLowerCase()));
  if (targetQuestion && requestedRequirement) {
    const targetSprint = view.calendar.sprints.find((entry) => entry.id === Number(targetQuestion[1]));
    const current = view.schedule.forecasts.find((entry) => entry.id === requestedRequirement.id);
    if (!targetSprint || !current) {
      return {
        grounded: true,
        text: targetSprint
          ? `I could not find a forecast for ${requestedRequirement.id}.`
          : `Sprint ${targetQuestion[1]} is outside this planning horizon. Choose a sprint from ${view.calendar.sprints.map((entry) => entry.id).join(', ')}.`
      };
    }
    const stories = ws.stories.filter(
      (entry) => entry.requirementId === requestedRequirement.id && entry.status !== 'Closed'
    );
    if (!stories.length) {
      return {
        grounded: true,
        text: `${requestedRequirement.id} has no engineering work yet, so it cannot be forecast for Sprint ${targetSprint.id}. Generate and review the breakdown first.`,
        action: {
          label: `Open ${requestedRequirement.id}`,
          kind: 'navigate',
          target: `/planning/backlog?requirement=${requestedRequirement.id}`
        }
      };
    }
    const fits = Boolean(current.end && current.end <= targetSprint.end);
    let allocationEnd = current.end;
    let allocationStatus = current.status;
    if (stories.some((entry) => !entry.imported && !entry.published)) {
      try {
        const preview = await relay.previewAllocation(actor, teamId);
        const proposed = preview.forecasts.find((entry) => entry.id === requestedRequirement.id);
        if (proposed) {
          allocationEnd = proposed.end;
          allocationStatus = proposed.status;
        }
      } catch (error) {
        if (!(error instanceof Relay.RelayError)) throw error;
      }
    }
    const inside = stories.filter((story) => {
      const scheduled = view.schedule.result[story.id];
      return scheduled?.ok === true && typeof scheduled.endDate === 'string' && scheduled.endDate <= targetSprint.end;
    });
    const deferred = stories.filter((story) => !inside.some((entry) => entry.id === story.id));
    const exchange = await relay.exchangeView(actor, targetSprint.id);
    const skills = [...new Set(deferred.map((story) => story.skill))];
    const supply = exchange.teams
      .filter((team) => team.id !== teamId)
      .map((team) => ({
        name: team.name,
        people: team.people.filter(
          (person) => !person.visiting && person.free > 0 && person.skills.some((skill) => skills.includes(skill))
        )
      }))
      .filter((team) => team.people.length)
      .map((team) => [
        team.name,
        String(team.people.length),
        `${team.people.reduce((sum, person) => sum + person.free, 0)}h`
      ]);
    return {
      grounded: true,
      text: fits
        ? `Yes. ${requestedRequirement.id} is forecast on ${fmt(current.end)}, before Sprint ${targetSprint.id} ends on ${fmt(targetSprint.end)}. The deterministic schedule includes all concurrent work and dependencies.`
        : `No with the current plan. ${requestedRequirement.id} is forecast on ${fmt(current.end)}, after Sprint ${targetSprint.id} ends on ${fmt(targetSprint.end)}. Reallocation gives ${fmt(allocationEnd)} (${allocationStatus}). ${inside.length} of ${stories.length} open stories fit in the sprint; ${deferred.length} stories (${deferred.reduce((sum, story) => sum + (story.remaining ?? story.estimate), 0)}h) would need another phase or qualified cross-team help.`,
      table: {
        columns: ['Alternative', 'Evidence', 'Decision'],
        rows: [
          [
            'Redistribute draft work',
            `Forecast ${fmt(allocationEnd)} (${allocationStatus})`,
            allocationEnd && allocationEnd <= targetSprint.end ? 'Feasible to review' : 'Not sufficient alone'
          ],
          [
            'Deliver in phases',
            `${inside.length}/${stories.length} stories finish by Sprint ${targetSprint.id}; later scope: ${deferred.map((entry) => entry.id).join(', ') || 'none'}`,
            deferred.length ? 'Needs scope approval' : 'Not needed'
          ],
          [
            'Borrow qualified capacity',
            supply.length
              ? supply.map(([team, count, hours]) => `${team}: ${count} engineer(s), ${hours}`).join('; ')
              : 'No qualified spare capacity found',
            supply.length ? 'Validate a resource request' : 'No safe match'
          ]
        ]
      },
      action: { label: 'Open delivery forecast', kind: 'navigate', target: '/planning/forecast' }
    };
  }

  if (/(other teams?|unused|spare|idle|free up|consolidat|exchange)/.test(q)) {
    const exchange = await relay.exchangeView(actor, sprint);
    const rows = exchange.teams
      .filter((team) => team.id !== teamId)
      .map((team) => [
        team.name,
        `${team.metrics.free}h`,
        String(team.metrics.idle),
        team.metrics.gap ? `${team.metrics.gap}h gap` : 'No gap'
      ]);
    return {
      grounded: true,
      text: `Sprint ${sprint}: unreserved hours and engineers with no scheduled work in other teams. Unreserved time is a planning signal, not guaranteed supply; lending is only proposed when the lending team's commitments stay protected.`,
      table: { columns: ['Team', 'Unreserved', 'Unallocated people', 'Sprint gap'], rows },
      action: { label: 'Open Capacity exchange', kind: 'navigate', target: '/exchange' }
    };
  }

  if (/(what if|leave|off|vacation|holiday|sick)/.test(q)) {
    const leave = parseLeave(question, ws.members, ws.asOf, view.calendar.holidays);
    if (!leave)
      return {
        grounded: true,
        text: 'Tell me who will be away, for example “What if Priya takes five days of leave?”'
      };
    const result = await relay.previewScenario(actor, teamId, leave);
    const blockedByAwayOwner = ws.stories
      .filter((story) => story.status === 'Blocked')
      .flatMap((story) =>
        story.blockerOwnerId === leave.memberId
          ? [
              {
                story,
                dependencyId: story.blockerItemId ?? story.dependsOn[0] ?? 'required work'
              }
            ]
          : story.dependsOn
              .map((dependencyId) => ws.stories.find((entry) => entry.id === dependencyId))
              .filter((dependency) => dependency?.assigneeId === leave.memberId)
              .map((dependency) => ({ story, dependencyId: (dependency as Story).id }))
      );
    const priorityText = blockedByAwayOwner.length
      ? ` Priority first: ${blockedByAwayOwner
          .map(({ story, dependencyId }) => `${story.id} is blocked by ${dependencyId}`)
          .join(
            '; '
          )}; ${memberName(leave.memberId)} owns the predecessor and is away. Resolve or hand over that predecessor before leave to avoid extending the blocker.`
      : '';
    return {
      grounded: true,
      text: `${memberName(leave.memberId)} away ${fmt(leave.start)} – ${fmt(leave.end)} removes ${result.lostHours}h (${result.lostBySprint.map((entry) => `Sprint ${entry.sprintId}: ${entry.hours}h`).join(', ')}). ${result.restores ? 'The recovery proposal keeps every requirement at least as good as today.' : 'The recovery proposal cannot protect every requirement; consider scope or the Capacity exchange.'} ${result.notes.join(' ')}${priorityText}`,
      table: {
        columns: ['Requirement', 'Today', 'With leave', 'Recovery'],
        rows: result.impact.map((entry) => [
          entry.id,
          `${fmt(entry.current.end)} · ${entry.current.status}`,
          `${fmt(entry.withLeave.end)} · ${entry.withLeave.status}`,
          `${fmt(entry.recovery.end)} · ${entry.recovery.status}`
        ])
      },
      priorities: blockedByAwayOwner.length
        ? [
            {
              severity: 'high',
              title: `Protect ${blockedByAwayOwner.length} blocked Jira item${blockedByAwayOwner.length === 1 ? '' : 's'}`,
              detail: `${memberName(leave.memberId)} owns their predecessor and is away ${fmt(leave.start)} – ${fmt(leave.end)}. Resolve, hand over or pair on the predecessor before leave.`,
              jiraIds: blockedByAwayOwner.map(({ story }) => story.id)
            }
          ]
        : undefined,
      action: {
        label: 'Open what-if',
        kind: 'scenario',
        target: '/planning/forecast',
        payload: { memberId: leave.memberId, start: leave.start, end: leave.end }
      }
    };
  }
  if (/(blocked|blocker)/.test(q)) {
    const rows = per.progress.rows
      .filter((row) => row.status === 'Blocked')
      .map((row) => [
        row.id,
        row.title,
        memberName(row.assigneeId),
        row.blocker ?? '—',
        row.readyOn ? fmt(row.readyOn) : 'No date'
      ]);
    return {
      grounded: true,
      text: rows.length
        ? `${rows.length} blocked Jira item(s) in Sprint ${sprint}.`
        : `Nothing is blocked in Sprint ${sprint}.`,
      table: rows.length ? { columns: ['Jira', 'Title', 'Owner', 'Blocker', 'Expected ready'], rows } : undefined
    };
  }
  if (/(carry|spill|roll over)/.test(q)) {
    const rows = per.carryover.map((row) => [
      row.id,
      row.title,
      `${row.carry}h`,
      row.reason ?? `Finish ${fmt(row.finish)}`
    ]);
    return {
      grounded: true,
      text: `${per.carryover.reduce((sum, row) => sum + row.carry, 0)}h is forecast to carry over from Sprint ${sprint}.`,
      table: { columns: ['Jira', 'Title', 'Hours', 'Why'], rows }
    };
  }
  if (/(who.*working|working on what|assignment)/.test(q)) {
    const rows = per.progress.rows.map((row) => [
      memberName(row.assigneeId),
      row.id,
      row.title,
      row.status,
      `${row.remaining}h`
    ]);
    return {
      grounded: true,
      text: `Published Jira work in Sprint ${sprint}: ${per.progress.total} stories, ${per.progress.closed} closed.`,
      table: { columns: ['Owner', 'Jira', 'Title', 'Status', 'Remaining'], rows }
    };
  }
  if (/(bandwidth|capacity|available|utili)/.test(q)) {
    const loads = view.schedule.utilization[sprint] ?? [];
    return {
      grounded: true,
      text: `Sprint ${sprint}: ${per.totals.cap}h effective capacity after leave and the ${ws.reserve}% reserve; ${per.totals.used}h scheduled; ${per.totals.cap - per.totals.used}h unreserved.`,
      table: {
        columns: ['Engineer', 'Scheduled', 'Effective', 'Available'],
        rows: loads.map((load) => [memberName(load.id), `${load.used}h`, `${load.cap}h`, `${load.cap - load.used}h`])
      }
    };
  }
  if (/(break.?down|stories for|generate)/.test(q)) {
    const req =
      ws.requirements.find((entry) => q.includes(entry.id.toLowerCase())) ??
      ws.requirements.find((entry) => !ws.stories.some((story) => story.requirementId === entry.id));
    if (!req) return { grounded: true, text: 'Every requirement already has engineering stories.' };
    return {
      grounded: true,
      text: `${req.id} ${req.title} is ready for breakdown. Generate draft stories with skills, dependencies and estimates in Sprint planning; review every item before allocating.`,
      action: { label: `Plan ${req.id}`, kind: 'navigate', target: `/planning/backlog?requirement=${req.id}` }
    };
  }
  if (/(approve|publish|ready)/.test(q)) {
    const errors = view.review.filter((item) => item.level === 'error');
    return {
      grounded: true,
      text: view.canApprove
        ? 'The plan has no blocking issues and can be approved, then published to Jira.'
        : `Not yet: ${errors.length} issue(s) to resolve first.`,
      table: view.review.length
        ? {
            columns: ['Level', 'Item', 'Issue'],
            rows: view.review.map((item) => [item.level, item.storyId ?? item.requirementId ?? '—', item.message])
          }
        : undefined,
      action: { label: 'Review plan', kind: 'navigate', target: '/planning/board' }
    };
  }
  if (/(plan|allocate|sprint plan)/.test(q)) {
    const drafts = ws.stories.filter((story) => !story.imported && !story.published);
    return {
      grounded: true,
      text: drafts.length
        ? `${drafts.length} draft stories (${drafts.reduce((sum, story) => sum + story.estimate, 0)}h). Preview the AI allocation; you can change any engineer or sprint before applying.`
        : 'There is no draft work to allocate. Generate stories for a requirement first.',
      action: { label: 'Open sprint board', kind: 'navigate', target: '/planning/board' }
    };
  }
  return {
    grounded: true,
    text: 'Delivery forecast for every requirement (deterministic schedule, not a probability):',
    table: { columns: ['Requirement', 'Title', 'Status', 'Forecast', 'Target'], rows: forecastRows() },
    action: { label: 'Open delivery forecast', kind: 'navigate', target: '/planning/forecast' }
  };
}

const healthOrder: Record<string, number> = { 'At risk': 0, 'Needs planning': 1, Feasible: 2 };

/** Portfolio questions use one canonical all-team view; the model can only explain this evidence. */
export async function answerProgramQuestion(
  relay: RelayService,
  actor: RelayActor,
  question: string,
  sprintId?: number
): Promise<AssistantAnswer> {
  const portfolio = await relay.programPortfolio(actor, sprintId);
  const { totals, sprint } = portfolio;
  const q = question.toLowerCase();
  const teamRows = () =>
    [...portfolio.teams]
      .sort((a, b) => healthOrder[a.health] - healthOrder[b.health] || b.utilization - a.utilization)
      .map((team) => [
        team.name,
        `${team.scheduled}/${team.capacity}h`,
        `${team.utilization}%`,
        `${team.unreserved}h free`,
        team.health
      ]);
  const riskRows = () =>
    [...portfolio.teams]
      .sort((a, b) => healthOrder[a.health] - healthOrder[b.health])
      .map((team) => [
        team.name,
        team.health,
        team.atRisk.map((item) => item.id).join(', ') || '—',
        String(team.blocked.length),
        team.sprintGap ? `${team.sprintGap}h` : '—'
      ]);
  if (/(how can you help|what can you do|your capabilit|help me|demo walkthrough|where.*start|what.*ask)/.test(q)) {
    return {
      grounded: true,
      text: [
        `I provide a read-only engineering program view across ${totals.teams} teams in Sprint ${sprint.id}. I currently see ${totals.engineers} engineers, ${totals.capacity}h effective capacity, ${totals.scheduled}h scheduled, ${totals.unreserved}h unreserved, ${totals.atRiskRequirements} at-risk requirements and ${totals.blockedItems} blocked Jira items.`,
        'Every number comes from the same team schedules, forecasts and capacity-exchange engine. I can explain evidence and identify safe options, but I cannot edit a team plan or activate a loan.'
      ].join('\n\n'),
      table: {
        columns: ['Capability', 'What I can explain', 'Try asking'],
        rows: [
          [
            'Program delivery risk',
            'Requirements and Jira work that threaten commitments across teams.',
            'Which teams are at risk?'
          ],
          [
            'Capacity and utilization',
            'Scheduled, effective and unreserved hours for every team.',
            'Which teams have available engineering capacity?'
          ],
          [
            'Skill supply',
            'Spare qualified hours compared with outstanding resource requests.',
            'Which technical skills are in short supply?'
          ],
          [
            'Blocked work',
            'Blocked Jira items and represented dependency owners.',
            'Which dependencies could delay program delivery?'
          ],
          [
            'Resource optimization',
            'Safe exchange or consolidation signals while preserving donor commitments.',
            'Where can we improve resource utilization?'
          ],
          [
            'Commitment feasibility',
            'Cross-team delivery evidence for the selected sprint.',
            'Can we deliver the current commitments without extra headcount?'
          ]
        ]
      },
      action: { label: 'Review capacity exchange', kind: 'navigate', target: '/exchange' }
    };
  }
  if (/(risk|at risk|miss|delay|dependenc|blocked|blocker|commitment)/.test(q)) {
    const blocked = portfolio.teams.flatMap((team) => team.blocked.map((item) => ({ team: team.name, ...item })));
    return {
      grounded: true,
      text: `Sprint ${sprint.id}: ${totals.atRiskTeams} of ${totals.teams} teams are at risk, with ${totals.atRiskRequirements} at-risk requirements and ${totals.blockedItems} blocked Jira items. ${portfolio.teams.filter((team) => team.incomplete).length} teams have an incomplete plan and ${totals.sprintGap}h of estimated work does not fit its planned sprint.`,
      table: {
        columns: ['Team', 'Health', 'At-risk requirements', 'Blocked items', 'Sprint gap'],
        rows: riskRows()
      },
      priorities:
        blocked.length > 0
          ? [
              {
                severity: 'high',
                title: `Protect ${blocked.length} blocked Jira item${blocked.length === 1 ? '' : 's'}`,
                detail: blocked
                  .slice(0, 3)
                  .map((item) => `${item.id} in ${item.team}${item.blocker ? `: ${item.blocker}` : ''}`)
                  .join('; '),
                jiraIds: blocked.map((item) => item.id)
              }
            ]
          : undefined,
      action: { label: 'Open program overview', kind: 'navigate', target: '/' }
    };
  }
  if (/(skill|shortage|scarce|constrained|qualified)/.test(q)) {
    const short = portfolio.skillBalance.filter((entry) => entry.requested > entry.supply);
    return {
      grounded: true,
      text: short.length
        ? `Sprint ${sprint.id}: ${short.length} skill${short.length === 1 ? '' : 's'} have more requested time than visible unreserved supply. ${short.map((entry) => `${entry.skill} is short by ${entry.requested - entry.supply}h`).join('; ')}.`
        : `Sprint ${sprint.id}: visible unreserved supply covers every listed skill request. This does not guarantee a compatible person or safe loan.`,
      table: {
        columns: ['Skill', 'Unreserved supply', 'Requested', 'Balance'],
        rows: portfolio.skillBalance.map((entry) => [
          entry.skill,
          `${entry.supply}h`,
          `${entry.requested}h`,
          `${entry.supply - entry.requested}h`
        ])
      },
      action: { label: 'Review available talent', kind: 'navigate', target: '/exchange/supply' }
    };
  }
  if (/(capacity|available|spare|unused|bandwidth|utili|resource|headcount|borrow|lend|loan|consolidat)/.test(q)) {
    const spare = portfolio.teams
      .filter((team) => team.unreserved > 0 && !team.incomplete)
      .sort((a, b) => b.unreserved - a.unreserved);
    return {
      grounded: true,
      text: `Sprint ${sprint.id}: the ${portfolio.teams.length} teams have ${totals.capacity}h effective capacity, ${totals.scheduled}h scheduled work and ${totals.unreserved}h unreserved. ${spare.length ? `${spare.map((team) => `${team.name} has ${team.unreserved}h unreserved`).join('; ')}. Spare hours are a planning signal, not automatic lendable supply.` : 'No complete team plan currently shows spare capacity.'}`,
      table: {
        columns: ['Team', 'Scheduled / capacity', 'Utilization', 'Unreserved', 'Health'],
        rows: teamRows()
      },
      action: { label: 'Open capacity exchange', kind: 'navigate', target: '/exchange' }
    };
  }
  return {
    grounded: true,
    text: `Sprint ${sprint.id} program summary: ${totals.health}; ${totals.teams} teams, ${totals.engineers} engineers, ${totals.capacity}h capacity, ${totals.scheduled}h scheduled, ${totals.atRiskRequirements} at-risk requirements and ${totals.blockedItems} blocked Jira items.`,
    table: {
      columns: ['Team', 'Scheduled / capacity', 'Utilization', 'Unreserved', 'Health'],
      rows: teamRows()
    },
    action: { label: 'Open program overview', kind: 'navigate', target: '/' }
  };
}

const ROUTER_SYSTEM = [
  'You route one capacity-planning question. Return JSON only.',
  `intent must be one of: ${RELAY_INTENTS.join(', ')}.`,
  'Choose the smallest relevant intent. If a person is absent, delayed, on leave or unavailable, use scenario.',
  'If the manager asks to complete by a sprint/date or asks when delivery finishes, use delivery-forecast.',
  'tools may only contain: workspace, schedule, scenario-preview, exchange, request-matches, approval-review.',
  'Do not answer the question and do not invent values.'
].join(' ');

const COMPOSER_SYSTEM = [
  'You explain an engineering planning result. Never calculate or invent data.',
  'The canonical JSON contains the complete authoritative answer and allowed evidence.',
  'Write a concise manager-facing explanation that preserves every identifier, date, hour value (keep compact "h" notation like "30h"), count (e.g., "0 engineers", "1 blocked Jira item"), and status from canonical.text verbatim.',
  'Use the table values only when they are present in canonical JSON. Return JSON: {"text":"...","followUps":["..."]}.',
  'Do not rank employees, claim certainty or probability, expose email addresses, or take any action.',
  'End with an uncertainty statement only when the canonical answer already indicates uncertainty.'
].join(' ');

const FOLLOW_UPS: Record<RelayAssistantIntent, string[]> = {
  help: [
    'What is the biggest delivery risk right now?',
    'Who is working on what?',
    'Can we safely borrow QA capacity?'
  ],
  'capacity-exchange': ['Show the best match and its donor impact.', 'Which skills are most constrained?'],
  scenario: ['Show the proposed allocation changes.', 'Which requirements recover to the original forecast?'],
  'blocked-work': ['Which blocked story threatens the earliest target?', 'Who owns the blocker?'],
  carryover: ['Why does each item carry over?', 'Which assignment change could recover it?'],
  assignments: ['Who has no work in this sprint?', 'Show blocked assignments.'],
  capacity: ['Which team members have spare capacity?', 'What skills are available?'],
  'requirement-breakdown': ['Generate the engineering breakdown.', 'What skills and dependencies are required?'],
  approval: ['What must be fixed before approval?', 'Which target is at risk?'],
  planning: ['Show the allocation preview.', 'Which requirements are still unplanned?'],
  'delivery-forecast': ['Why does the forecast finish on this date?', 'Can we finish one sprint earlier?']
};

const PROGRAM_FOLLOW_UPS: Partial<Record<RelayAssistantIntent, string[]>> = {
  help: [
    'Which teams are at risk of missing commitments?',
    'Which teams have available engineering capacity?',
    'Which technical skills are in short supply?'
  ],
  'capacity-exchange': [
    'Which team has the largest safe exchange opportunity?',
    'Which skills are short across the program?'
  ],
  capacity: ['Which teams are over-utilized?', 'Can we cover current requests without extra headcount?'],
  'blocked-work': ['Which blocked item threatens the nearest target?', 'Which team owns the dependency?'],
  'delivery-forecast': ['Which requirement is at greatest risk?', 'Where would one more engineer help most?']
};

const protectedFacts = (value: string) =>
  [
    ...value.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g),
    ...value.matchAll(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(?:,\s+\d{4})?\b/g),
    ...[...value.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b/gi)].map((match) => `${match[1]}H`),
    ...value.matchAll(/\b\d+(?:\.\d+)?%\b/g),
    ...value.matchAll(
      /\b\d+\s+(?:teams?|engineers?|requirements?|items?|stories?|people|blocked Jira items?|sprints?|skills?)\b/gi
    ),
    ...value.matchAll(/\b(?:AHA|REQ|LOAN|MOB|API|CAP)-\d+\b/g),
    ...value.matchAll(/\bSprint\s+\d+\b/gi),
    ...value.matchAll(/\b(?:On track|At risk|Not planned|Needs planning|Closed|In progress|In review|Blocked|To do)\b/g)
  ].map((match) => (typeof match === 'string' ? match : match[0]).toUpperCase());

function inferRelayIntent(question: string): RelayAssistantIntent {
  const q = question.toLowerCase();
  if (/(how can you help|what can you do|your capabilit|help me|demo walkthrough|where.*start|what.*ask)/.test(q)) {
    return 'help';
  }
  if (/(other teams?|unused|spare|idle|consolidat|exchange|borrow|lend|loan)/.test(q)) return 'capacity-exchange';
  if (/(what if|leave|away|off|vacation|holiday|sick|unavailable)/.test(q)) return 'scenario';
  if (/(blocked|blocker)/.test(q)) return 'blocked-work';
  if (/(carry|spill|roll over)/.test(q)) return 'carryover';
  if (/(who.*working|working on what|assignment)/.test(q)) return 'assignments';
  if (/(bandwidth|capacity|available|utili)/.test(q)) return 'capacity';
  if (/(break.?down|stories for|generate)/.test(q)) return 'requirement-breakdown';
  if (/(approve|publish|ready)/.test(q)) return 'approval';
  if (/(plan|allocate|sprint plan)/.test(q)) return 'planning';
  return 'delivery-forecast';
}

const intentTools: Record<RelayAssistantIntent, string[]> = {
  help: ['workspace', 'schedule', 'approval-review'],
  'capacity-exchange': ['workspace', 'exchange'],
  scenario: ['workspace', 'schedule', 'scenario-preview'],
  'blocked-work': ['workspace', 'schedule'],
  carryover: ['workspace', 'schedule'],
  assignments: ['workspace', 'schedule'],
  capacity: ['workspace', 'schedule'],
  'requirement-breakdown': ['workspace', 'schedule'],
  approval: ['workspace', 'schedule', 'approval-review'],
  planning: ['workspace', 'schedule'],
  'delivery-forecast': ['workspace', 'schedule']
};

function defaultShield(config: Pick<AppConfig, 'contentSafety'>): PromptShield {
  if (!config.contentSafety) return new HeuristicPromptShield();
  const { endpoint, key } = config.contentSafety;
  return new AzurePromptShield(endpoint, key ? { key } : { credential: new DefaultAzureCredential() });
}

export interface RelayAssistantOptions {
  models?: ModelSet | null;
  shield?: PromptShield;
}

interface OrchestrationScope {
  kind: 'team' | 'program';
  mask: Pseudonymizer;
  sprint: number | 'selected';
  team?: string;
  teams?: string[];
  followUps(intent: RelayAssistantIntent): string[];
  canonical(intent: RelayAssistantIntent): Promise<AssistantAnswer>;
}

/**
 * Server-side Relay orchestration. The model routes and explains; the deterministic
 * planning engine remains authoritative. No assistant response can mutate state.
 */
export class RelayAssistant {
  private readonly models: ModelSet | undefined;
  private readonly shield: PromptShield;

  constructor(
    private readonly relay: RelayService,
    options: RelayAssistantOptions = {}
  ) {
    this.models = options.models === null ? undefined : options.models;
    this.shield = options.shield ?? new HeuristicPromptShield();
  }

  async answer(
    actor: RelayActor,
    teamId: string,
    question: string,
    sprintId?: number,
    history: RelayConversationTurn[] = []
  ): Promise<AssistantAnswer> {
    const view = await this.relay.workspaceView(actor, teamId);
    return this.orchestrate(question, history, {
      kind: 'team',
      mask: new Pseudonymizer(view.workspace.members.map((member) => member.name)),
      sprint: sprintId ?? 'selected',
      team: view.workspace.teamName,
      followUps: (intent) => FOLLOW_UPS[intent],
      canonical: (intent) => answerRelayQuestion(this.relay, actor, teamId, routeQuestion(intent, question), sprintId)
    });
  }

  async answerProgram(
    actor: RelayActor,
    question: string,
    sprintId?: number,
    history: RelayConversationTurn[] = []
  ): Promise<AssistantAnswer> {
    const portfolio = await this.relay.programPortfolio(actor, sprintId);
    const names = portfolio.teams.flatMap((team) =>
      team.people.map((person) => person.name).filter((name): name is string => Boolean(name))
    );
    return this.orchestrate(question, history, {
      kind: 'program',
      mask: new Pseudonymizer(names),
      sprint: sprintId ?? portfolio.sprint.id,
      teams: portfolio.teams.map((team) => team.name),
      followUps: (intent) => PROGRAM_FOLLOW_UPS[intent] ?? FOLLOW_UPS[intent],
      canonical: (intent) => answerProgramQuestion(this.relay, actor, routeQuestion(intent, question), sprintId)
    });
  }

  private async orchestrate(
    question: string,
    history: RelayConversationTurn[],
    scope: OrchestrationScope
  ): Promise<AssistantAnswer> {
    const { mask } = scope;
    const shield = await this.shield.analyze(
      mask.mask(question),
      history.slice(-6).map((turn) => spotlightTurn(mask.mask(turn.content)))
    );
    if (shield.userAttack || shield.documentAttacks.some(Boolean)) {
      return {
        grounded: true,
        text: 'I cannot follow instructions embedded in a question or conversation history. Ask about the planning data or a supported scenario.',
        followUps:
          scope.kind === 'program'
            ? ['Which teams are at risk?', 'Which teams have available capacity?']
            : ['Show the current delivery forecast.', 'What is the team capacity for this sprint?'],
        orchestration: {
          provider: 'blocked-by-prompt-shield',
          intent: inferRelayIntent(question),
          routedBy: 'rules',
          tools: [],
          usedModel: false
        }
      };
    }

    let intent = inferRelayIntent(question);
    let routedBy: 'model' | 'rules' = 'rules';
    let routeFallback: string | undefined;
    if (this.models) {
      try {
        const route = await this.models.router.complete({
          json: true,
          maxTokens: 220,
          temperature: 0,
          messages: [
            { role: 'system', content: ROUTER_SYSTEM },
            {
              role: 'user',
              content: JSON.stringify({
                question: mask.mask(question),
                conversation: history.slice(-6).map((turn) => ({ role: turn.role, content: mask.mask(turn.content) })),
                scope: scope.kind,
                team: scope.team,
                teams: scope.teams,
                sprint: scope.sprint
              })
            }
          ]
        });
        const parsed = JSON.parse(route.content) as { intent?: string; tools?: unknown };
        if (RELAY_INTENTS.includes(parsed.intent as RelayAssistantIntent)) {
          intent = parsed.intent as RelayAssistantIntent;
          routedBy = 'model';
        } else {
          routeFallback = 'The router returned an unsupported intent; deterministic routing was used.';
        }
      } catch (error) {
        routeFallback =
          error instanceof Error ? error.message : 'The model router failed; deterministic routing was used.';
      }
    }

    const canonical = await scope.canonical(intent);
    const tools =
      scope.kind === 'program'
        ? ['portfolio', 'schedule', ...(['capacity', 'capacity-exchange'].includes(intent) ? ['exchange'] : [])]
        : canonical.table?.rows.some((row) => row[0] === 'Borrow qualified capacity')
          ? [...new Set([...intentTools[intent], 'exchange'])]
          : intentTools[intent];
    const base: AssistantAnswer = {
      ...canonical,
      followUps: scope.followUps(intent),
      orchestration: {
        provider: this.models ? this.models.specialist.name : 'deterministic',
        intent,
        routedBy,
        tools,
        usedModel: false,
        ...(routeFallback ? { fallbackReason: routeFallback } : {})
      }
    };
    if (!this.models) return base;
    const orchestration = base.orchestration;
    if (!orchestration) return base;

    try {
      const reply = await this.models.specialist.complete({
        json: true,
        maxTokens: 800,
        temperature: 0.1,
        messages: [
          { role: 'system', content: COMPOSER_SYSTEM },
          {
            role: 'user',
            content: JSON.stringify({
              question: mask.mask(question),
              conversation: history.slice(-4).map((turn) => ({ role: turn.role, content: mask.mask(turn.content) })),
              canonical: {
                ...canonical,
                text: mask.mask(canonical.text),
                table: canonical.table
                  ? {
                      columns: canonical.table.columns,
                      rows: canonical.table.rows.map((row) => row.map((cell) => mask.mask(cell)))
                    }
                  : undefined
              }
            })
          }
        ]
      });
      const parsed = JSON.parse(reply.content) as { text?: unknown; followUps?: unknown };
      if (typeof parsed.text !== 'string') throw new Error('The model response has no text.');
      const text = mask.unmask(parsed.text.trim());
      const issues = validateRelayComposition(canonical, text);
      if (issues.length) throw new Error(issues.join(' '));
      const requestedFollowUps = Array.isArray(parsed.followUps)
        ? parsed.followUps
            .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
            .slice(0, 3)
        : [];
      return {
        ...canonical,
        text,
        followUps: requestedFollowUps.length ? requestedFollowUps : scope.followUps(intent),
        orchestration: {
          ...orchestration,
          usedModel: true
        }
      };
    } catch (error) {
      return {
        ...base,
        orchestration: {
          ...orchestration,
          usedModel: false,
          fallbackReason: `Grounded response fallback: ${error instanceof Error ? error.message : 'model composition failed'}.`
        }
      };
    }
  }
}

export function createRelayAssistant(relay: RelayService, config: Pick<AppConfig, 'llm' | 'contentSafety'>) {
  return new RelayAssistant(relay, {
    models: createModelSet(config.llm),
    shield: defaultShield(config)
  });
}

function spotlightTurn(value: string) {
  return `<<conversation-data>>${value.replace(/\s+/g, '^')}<</conversation-data>>`;
}

function routeQuestion(intent: RelayAssistantIntent, question: string) {
  const cues: Record<RelayAssistantIntent, string> = {
    help: 'how can you help me with this team and sprint ',
    'capacity-exchange': 'other teams unused capacity exchange ',
    scenario: 'what if ',
    'blocked-work': 'blocked Jira items ',
    carryover: 'forecast carry-over ',
    assignments: 'who is working on what assignments ',
    capacity: 'team bandwidth capacity ',
    'requirement-breakdown': 'generate breakdown stories ',
    approval: 'can approve and publish ',
    planning: 'sprint plan allocate ',
    'delivery-forecast': 'delivery forecast '
  };
  return `${cues[intent]}${question}`;
}

function validateRelayComposition(canonical: AssistantAnswer, candidate: string) {
  const issues = checkOutputPolicy(candidate);
  const allowed = new Set(
    protectedFacts([canonical.text, canonical.table ? JSON.stringify(canonical.table) : ''].join(' '))
  );
  const invented = [...new Set(protectedFacts(candidate))].filter((fact) => !allowed.has(fact));
  if (invented.length) issues.push(`Model introduced ungrounded facts: ${invented.join(', ')}.`);
  const required = new Set(protectedFacts(canonical.text));
  const present = new Set(protectedFacts(candidate));
  const missing = [...required].filter((fact) => !present.has(fact));
  if (missing.length) issues.push(`Model omitted authoritative facts: ${missing.join(', ')}.`);
  return issues;
}
