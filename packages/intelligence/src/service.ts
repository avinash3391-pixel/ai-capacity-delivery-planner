import { createPlanningDatasetProvider, type PlanningDatasetProvider } from '@planner/connectors';
import type { PlanningDataset } from '@planner/domain';
import {
  addDays,
  assessSkillFeasibility,
  buildDeliveryPlan,
  calculateTeamCapacity,
  capacityEquation,
  DEFAULT_EPIC_ID,
  findSkillCandidates,
  formatDisplayDate,
  formatHours,
  formatShortDate,
  resolveSkillMention,
  todayIso,
  validateDeliveryAssessment
} from '@planner/planning';
import { loadConfig } from '@planner/platform';
import { reviewAndGroundResponse } from './grounding-gate.js';
import { NoopResponseReviewer, type ResponseReviewer } from './response-reviewer.js';
import { detectIntent } from './intent.js';
import { renderDeliveryAssessment } from './response-renderer.js';

function defaultEpicId(): string {
  const config = loadConfig();
  return config.data.source === 'real' ? (config.planning.epicId ?? DEFAULT_EPIC_ID) : DEFAULT_EPIC_ID;
}

export class CapacityPlannerAgent {
  constructor(
    private readonly datasets: PlanningDatasetProvider = createPlanningDatasetProvider(),
    private readonly epicId = defaultEpicId(),
    private readonly responseReviewer: ResponseReviewer = new NoopResponseReviewer()
  ) {}

  async respond(message: string): Promise<string> {
    const text = message.trim();
    if (detectIntent(text).type === 'HELP') return helpText();

    const dataset = await this.datasets.getDataset();
    const asOfDate = dataset.asOfDate ?? todayIso();
    // Year-less dates such as "December 17" resolve against the data snapshot, not the wall clock.
    const intent = detectIntent(text, new Date(`${asOfDate}T00:00:00Z`));
    const planningDataNote =
      dataset.dataSource === 'MOCK'
        ? '_Illustrative mock data; not live enterprise records._'
        : '_Based on configured planning data._';

    switch (intent.type) {
      case 'LEAVE_QUERY':
        return this.leave(dataset, asOfDate, intent.weeks);
      case 'SPRINT_BANDWIDTH':
        return this.sprintBandwidth(dataset);
      case 'WORK_OVERVIEW':
        return this.workOverview(dataset, intent.filter);
      case 'TEAM_ROSTER':
        return this.roster(dataset, planningDataNote);
      case 'SKILL_SEARCH':
        return this.skillSearch(dataset, text, planningDataNote);
      case 'CAPACITY':
        return this.capacity(dataset, planningDataNote);
      case 'RECOMMENDATIONS':
        return this.recommendations(dataset, planningDataNote);
      default: {
        const requestedTargetDate = intent.type === 'DELIVERY_PLAN' ? intent.requestedTargetDate : undefined;
        const plan = buildDeliveryPlan(dataset, this.epicId, {
          targetDate: requestedTargetDate,
          includeForecast: true
        });
        const assessment = validateDeliveryAssessment(dataset, plan, this.epicId, {
          requestedTargetDate,
          requestKind: intent.type === 'DELIVERY_FORECAST' ? 'DELIVERY_FORECAST' : 'TARGET_DATE'
        });
        const canonicalResponse = renderDeliveryAssessment(assessment);
        const reviewed = await reviewAndGroundResponse(canonicalResponse, assessment, this.responseReviewer);
        return `${reviewed.response}\n\n${planningDataNote}`;
      }
    }
  }

  private leave(dataset: PlanningDataset, asOfDate: string, weeks: number): string {
    if (!dataset.leaveScheduleAvailable) {
      return 'Employee-specific leave schedules are not connected for this data source, so I can’t reliably identify who is on leave.';
    }
    const endDate = addDays(asOfDate, weeks * 7);
    const heading = `${dataset.dataSource === 'MOCK' ? 'Sample leave schedule' : 'Leave schedule'} (${formatDisplayDate(asOfDate)} to ${formatDisplayDate(endDate)})`;
    const entries = dataset.employees.flatMap((employee) =>
      (employee.leavePeriods ?? [])
        .filter((period) => period.startDate <= endDate && period.endDate >= asOfDate)
        .map(
          (period) =>
            `- **${employee.name}** — ${formatShortDate(period.startDate)} to ${formatShortDate(period.endDate)}`
        )
    );
    const holidays = (dataset.holidays ?? [])
      .filter((holiday) => holiday.date >= asOfDate && holiday.date <= endDate)
      .map((holiday) => `- **${holiday.name}** — ${formatShortDate(holiday.date)} (holiday)`);
    if (!entries.length && !holidays.length) {
      return `**${heading}**\n\nNo team members are marked as on leave in this period.`;
    }
    const note =
      dataset.dataSource === 'MOCK'
        ? '_These are illustrative mock dates, not actual employee leave records._'
        : '_Leave dates come from the configured absence source._';
    return [`**${heading}**`, '', ...entries, ...holidays, '', note].join('\n');
  }

  private sprintBandwidth(dataset: PlanningDataset): string {
    if (!dataset.currentSprintName) {
      return `I interpret bandwidth as current-sprint scope, not annual capacity. The current sprint is not configured for ${dataset.teamName}, so I can’t identify sprint work yet. Configure JIRA_CURRENT_SPRINT_NAME and the Jira sprint field to enable this view.`;
    }
    const sprintItems = dataset.workItems.filter(
      (item) => item.sprintName === dataset.currentSprintName && item.status !== 'DONE' && !item.deferredTo
    );
    if (!sprintItems.length) {
      return `**Current sprint bandwidth — ${dataset.currentSprintName}**\n\nNo open work items for this sprint were found in the current data. This view is scoped to the current sprint, not annual capacity.`;
    }
    const assignments = new Map<string, { items: string[]; remainingHours: number }>();
    for (const item of sprintItems) {
      const assignee = this.assigneeName(dataset, item.assignedEmployeeId, item.assigneeName);
      const entry = assignments.get(assignee) ?? { items: [], remainingHours: 0 };
      entry.items.push(`${item.id} (${item.title}, ${formatHours(item.remainingHours)} remaining)`);
      entry.remainingHours += item.remainingHours;
      assignments.set(assignee, entry);
    }
    const sourceNote =
      dataset.dataSource === 'MOCK'
        ? '_Illustrative mock sprint data; not a live Jira feed._'
        : '_Based on open Jira items tagged with the configured current sprint._';
    return [
      `**Current sprint bandwidth — ${dataset.currentSprintName}**`,
      '',
      ...[...assignments].map(
        ([assignee, entry]) =>
          `- **${assignee}** — ${formatHours(entry.remainingHours)} remaining across: ${entry.items.join('; ')}`
      ),
      '',
      'This is the remaining work assigned in the current sprint, not annual capacity or an estimate of unallocated availability.',
      sourceNote
    ].join('\n');
  }

  private workOverview(dataset: PlanningDataset, filter: 'ALL' | 'BUGS' | 'CARRY_OVER' | 'UNASSIGNED'): string {
    const workItems = dataset.workItems.filter((item) => {
      if (item.status === 'DONE' || item.deferredTo) return false;
      if (filter === 'BUGS') return item.type === 'BUG';
      if (filter === 'CARRY_OVER') return item.isCarryOver === true || (item.carryOverCount ?? 0) > 0;
      if (filter === 'UNASSIGNED') {
        return !item.assignedEmployeeId && !item.assigneeName && item.type !== 'INITIATIVE' && item.type !== 'EPIC';
      }
      return true;
    });
    const heading = {
      ALL: 'Current work overview',
      BUGS: 'Open bugs',
      CARRY_OVER: 'Open sprint carry-over',
      UNASSIGNED: 'Open unassigned tasks'
    }[filter];
    if (!workItems.length) {
      return `**${heading} — ${dataset.teamName}**\n\nNo matching open work items were found in the current data.`;
    }
    const rows = workItems.map((item) => {
      const assignee = this.assigneeName(dataset, item.assignedEmployeeId, item.assigneeName);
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
      return `- **${assignee}** — **${item.id}** (${item.type}, ${item.status}): ${item.title}${details.length ? `\n  ${details.join(' · ')}` : ''}`;
    });
    const disclaimer =
      dataset.dataSource === 'MOCK'
        ? '_Sample work-item data for demonstration; not a live Jira feed._'
        : '_Work items are from the configured Jira query; sprint and carry-over details depend on the configured Jira fields._';
    return [`**${heading} — ${dataset.teamName}**`, '', ...rows, '', disclaimer].join('\n');
  }

  private roster(dataset: PlanningDataset, planningDataNote: string): string {
    if (!dataset.employees.length) {
      return `No team members are available for **${dataset.teamName}** in the current employee data.`;
    }
    const team = calculateTeamCapacity(dataset, this.epicId);
    const period = `${formatShortDate(team.window.startDate)}-${formatShortDate(team.window.endDate)}`;
    const rows = team.people.map((person) => {
      const employee = dataset.employees.find((entry) => entry.id === person.employeeId);
      const skills = employee?.skills.length
        ? employee.skills.map((skill) => `${skill.name} (${skill.level.toLowerCase()})`).join(', ')
        : 'No skills recorded';
      const fte = employee?.fte !== undefined && employee.fte < 1 ? `, ${employee.fte} FTE` : '';
      const free = Math.max(0, person.netCapacityHours - person.otherAssignedHours - person.epicAssignedHours);
      return `- **${person.employeeName}** — ${person.role}${fte}; ${formatHours(person.netCapacityHours)} net capacity, ${formatHours(free)} not yet assigned in ${period}; ${skills}`;
    });
    return [
      `**${dataset.teamName} members**`,
      `As of: ${formatDisplayDate(dataset.asOfDate, 'not configured')}`,
      '',
      ...rows,
      '',
      planningDataNote
    ].join('\n');
  }

  private skillSearch(dataset: PlanningDataset, message: string, planningDataNote: string): string {
    const requestedSkill = resolveSkillMention(dataset, message);
    if (!requestedSkill) {
      return 'I could not identify a catalogued skill in that question. Try naming a technology or capability from the current team profile.';
    }
    const candidates = findSkillCandidates(dataset, requestedSkill, { epicId: this.epicId });
    if (!candidates.length)
      return `I could not find a team member with **${requestedSkill}** in the current skill data.`;

    const rows = candidates.map((candidate) => `- **${candidate.employeeName}** — ${candidate.reasons.join('; ')}`);
    const best = candidates.find((candidate) => candidate.qualifies);
    return [
      `**${requestedSkill} skill match — ${dataset.teamName}**`,
      '',
      ...rows,
      '',
      best
        ? `Best match: **${best.employeeName}**. Validate availability before assigning this person.`
        : `No one is recorded at intermediate level or above for ${requestedSkill}; treat these as pairing or training options.`,
      planningDataNote
    ].join('\n');
  }

  private capacity(dataset: PlanningDataset, planningDataNote: string): string {
    const team = calculateTeamCapacity(dataset, this.epicId);
    const feasibility = assessSkillFeasibility(dataset, team);
    const pooled =
      team.pooledGapHours < 0
        ? `${formatHours(-team.pooledGapHours)} short`
        : `${formatHours(team.pooledGapHours)} surplus`;
    const shortGroups = feasibility.groups.filter((group) => group.shortfallHours > 0);
    return [
      `**${dataset.teamName} capacity evidence**`,
      `As of: ${formatDisplayDate(dataset.asOfDate, 'not configured')}`,
      `Planning window: ${formatDisplayDate(team.window.startDate)} to ${formatDisplayDate(team.window.endDate)} (${team.window.workingDays} working days at ${formatHours(team.window.hoursPerWorkday)} per day)`,
      '',
      `- Available for epic work: **${capacityEquation(team)}**`,
      `- ${this.epicId} remaining effort: **${formatHours(team.demandHours)}**`,
      `- Pooled team balance: **${pooled}**`,
      shortGroups.length
        ? `- Skill-aware shortfall: **${formatHours(feasibility.shortfallHours)}** (${shortGroups
            .map((group) => `${group.key} ${formatHours(group.shortfallHours)}`)
            .join(', ')}); pooled hours from other skills cannot close it.`
        : '- Skill-aware shortfall: **0 h**; every skill group is covered by qualified people.',
      '',
      ...team.people.map(
        (person) =>
          `- ${person.employeeName}: ${formatHours(person.grossHours)} gross, ${formatHours(person.leaveHours + person.holidayHours)} leave/holidays, ${formatHours(person.overheadHours)} overhead, ${formatHours(person.otherAssignedHours)} other work, ${formatHours(person.availableForEpicHours)} for epic work`
      ),
      '',
      planningDataNote
    ].join('\n');
  }

  private recommendations(dataset: PlanningDataset, planningDataNote: string): string {
    const plan = buildDeliveryPlan(dataset, this.epicId);
    const recovery = plan.recoveryPlan;
    const lines = [`**Recommended recovery options — ${plan.teamName}**`, ''];
    if (recovery) {
      lines.push(
        `**Recovery plan** (evaluated together; ${recovery.meetsTarget ? 'meets' : 'does not meet'} the ${formatShortDate(plan.targetDate)} target):`,
        ...recovery.recommendationIds.map((id, index) => {
          const entry = plan.recommendations.find((recommendation) => recommendation.id === id);
          return `${index + 1}. ${entry?.title ?? id}`;
        }),
        `Combined effect: earliest completion ${recovery.effect.completionBefore ? formatDisplayDate(recovery.effect.completionBefore) : 'not calculable'} -> ${recovery.effect.completionAfter ? formatDisplayDate(recovery.effect.completionAfter) : 'not calculable'}; skill shortfall ${formatHours(recovery.effect.shortfallBeforeHours)} -> ${formatHours(recovery.effect.shortfallAfterHours)}.`,
        ''
      );
    } else if (!plan.recommendations.length) {
      lines.push('No action is needed: the current plan meets the target with the recorded data.', '');
    }
    if (plan.recommendations.length) {
      lines.push(
        'Each option below is evaluated on its own. They are alternatives for manager review, not automatic or cumulative assignments.',
        '',
        ...plan.recommendations.map(
          (entry, index) =>
            `${index + 1}. **${entry.title}**\n   Why: ${entry.rationale}\n   Effect: ${entry.impact}\n   Trade-off: ${entry.tradeOff}`
        ),
        ''
      );
    }
    lines.push(planningDataNote);
    return lines.join('\n');
  }

  private assigneeName(dataset: PlanningDataset, employeeId?: string, assigneeName?: string): string {
    return assigneeName ?? dataset.employees.find((person) => person.id === employeeId)?.name ?? 'Unassigned';
  }
}

function helpText(): string {
  return [
    '**AI Capacity & Delivery Planner**',
    '',
    'Try asking:',
    '- Can we deliver POFC Mobile by December 17?',
    '- When can we deliver the POFC app?',
    '- Show team capacity.',
    '- Who has React Native experience?',
    '- Who is working on what?',
    '- What is our bandwidth for the current sprint?',
    '- List tasks that are unassigned.',
    '- Show bugs or sprint carry-over.',
    '- Recommend the best recovery plan.'
  ].join('\n');
}
