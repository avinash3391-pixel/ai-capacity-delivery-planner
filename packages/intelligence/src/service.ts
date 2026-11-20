import { createPlanningDatasetProvider, type PlanningDatasetProvider } from '@planner/connectors';
import type { PlanningDataset } from '@planner/domain';
import {
  buildDeliveryPlan,
  calculateCapacity,
  findSkillCandidates,
  validateDeliveryAssessment
} from '@planner/planning';
import { loadConfig } from '@planner/platform';
import { reviewAndGroundResponse } from './grounding-gate.js';
import { NoopResponseReviewer, type ResponseReviewer } from './response-reviewer.js';
import { detectIntent } from './intent.js';
import { renderDeliveryAssessment } from './response-renderer.js';

const MOCK_EPIC_ID = 'PDS-117632';

function defaultEpicId(): string {
  const config = loadConfig();
  return config.data.source === 'real' ? (config.planning.epicId ?? MOCK_EPIC_ID) : MOCK_EPIC_ID;
}

export class CapacityPlannerAgent {
  constructor(
    private readonly datasets: PlanningDatasetProvider = createPlanningDatasetProvider(),
    private readonly epicId = defaultEpicId(),
    private readonly responseReviewer: ResponseReviewer = new NoopResponseReviewer()
  ) {}

  async respond(message: string): Promise<string> {
    const intent = detectIntent(message.trim());

    if (intent.type === 'HELP') {
      return [
        '**AI Capacity & Delivery Planner — MVP**',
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

    const dataset = await this.datasets.getDataset();
    const planningDataNote =
      dataset.dataSource === 'MOCK'
        ? '_Illustrative mock data; not live enterprise records._'
        : '_Based on configured planning data._';

    if (intent.type === 'LEAVE_QUERY') {
      if (!dataset.leaveScheduleAvailable) {
        return 'Employee-specific leave schedules are not connected for this data source, so I can’t reliably identify who is on leave.';
      }

      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);
      const startDate = today.toISOString().slice(0, 10);
      today.setUTCDate(today.getUTCDate() + intent.weeks * 7);
      const endDate = today.toISOString().slice(0, 10);
      const leaveEntries = dataset.employees.flatMap((employee) =>
        (employee.leavePeriods ?? [])
          .filter((period) => period.startDate <= endDate && period.endDate >= startDate)
          .map(
            (period) =>
              `- **${employee.name}** — ${this.formatDate(period.startDate)} to ${this.formatDate(period.endDate)}`
          )
      );
      const periodLabel = `${this.formatDate(startDate)} to ${this.formatDate(endDate)}`;

      if (!leaveEntries.length) {
        return `**Sample leave schedule (${periodLabel})**\n\nNo team members are marked as on leave in this sample data.`;
      }
      return [
        `**Sample leave schedule (${periodLabel})**`,
        '',
        ...leaveEntries,
        '',
        '_These are illustrative mock dates, not actual employee leave records._'
      ].join('\n');
    }

    if (intent.type === 'SPRINT_BANDWIDTH') {
      if (!dataset.currentSprintName) {
        return `I interpret bandwidth as current-sprint scope, not annual capacity. The current sprint is not configured for ${dataset.teamName}, so I can’t identify sprint work yet. Configure JIRA_CURRENT_SPRINT_NAME and the Jira sprint field to enable this view.`;
      }

      const sprintItems = dataset.workItems.filter(
        (item) => item.sprintName === dataset.currentSprintName && item.status !== 'DONE'
      );
      if (!sprintItems.length) {
        return `**Current sprint bandwidth — ${dataset.currentSprintName}**\n\nNo open work items for this sprint were found in the current data. This view is scoped to the current sprint, not annual capacity.`;
      }

      const assignments = new Map<string, { items: string[]; remainingHours: number }>();
      for (const item of sprintItems) {
        const employee = dataset.employees.find((person) => person.id === item.assignedEmployeeId);
        const assignee = item.assigneeName ?? employee?.name ?? 'Unassigned';
        const assignment = assignments.get(assignee) ?? { items: [], remainingHours: 0 };
        assignment.items.push(`${item.id} (${item.title}, ${item.remainingHours} h remaining)`);
        assignment.remainingHours += item.remainingHours;
        assignments.set(assignee, assignment);
      }

      const rows = [...assignments].map(
        ([assignee, assignment]) =>
          `- **${assignee}** — ${assignment.remainingHours} h remaining across: ${assignment.items.join('; ')}`
      );
      const sourceNote =
        dataset.dataSource === 'MOCK'
          ? '_Illustrative mock sprint data; not a live Jira feed._'
          : '_Based on open Jira items tagged with the configured current sprint. Available hours require sprint-level team capacity data, which is not currently connected._';
      return [
        `**Current sprint bandwidth — ${dataset.currentSprintName}**`,
        '',
        ...rows,
        '',
        'This is the remaining work assigned in the current sprint, not annual capacity or an estimate of unallocated availability.',
        sourceNote
      ].join('\n');
    }

    if (intent.type === 'WORK_OVERVIEW') {
      const workItems = dataset.workItems.filter((item) => {
        if (item.status === 'DONE') return false;
        if (intent.filter === 'BUGS') return item.type === 'BUG';
        if (intent.filter === 'CARRY_OVER') return item.isCarryOver === true;
        if (intent.filter === 'UNASSIGNED') {
          return !item.assignedEmployeeId && !item.assigneeName && item.type !== 'INITIATIVE' && item.type !== 'EPIC';
        }
        return true;
      });
      const heading =
        intent.filter === 'BUGS'
          ? 'Open bugs'
          : intent.filter === 'CARRY_OVER'
            ? 'Open sprint carry-over'
            : intent.filter === 'UNASSIGNED'
              ? 'Open unassigned tasks'
              : 'Current work overview';

      if (!workItems.length) {
        return `**${heading} — ${dataset.teamName}**\n\nNo matching open work items were found in the current data.`;
      }

      const rows = workItems.map((item) => {
        const employee = dataset.employees.find((person) => person.id === item.assignedEmployeeId);
        const assignee = item.assigneeName ?? employee?.name ?? 'Unassigned';
        const details = [
          item.description,
          item.sprintName ? `Sprint: ${item.sprintName}` : undefined,
          item.isCarryOver ? 'Carried over from a previous sprint' : undefined,
          item.remainingHours ? `${item.remainingHours} h remaining` : undefined
        ].filter(Boolean);
        return `- **${assignee}** — **${item.id}** (${item.type}, ${item.status}): ${item.title}${details.length ? `\n  ${details.join(' · ')}` : ''}`;
      });
      const disclaimer =
        dataset.dataSource === 'MOCK'
          ? '_Sample work-item data for demonstration; not a live Jira feed._'
          : '_Work items are from the configured Jira query; sprint and carry-over details depend on the configured Jira fields._';
      return [`**${heading} — ${dataset.teamName}**`, '', ...rows, '', disclaimer].join('\n');
    }

    if (intent.type === 'TEAM_ROSTER') {
      if (!dataset.employees.length)
        return `No team members are available for **${dataset.teamName}** in the current employee data.`;

      const periodLabel = this.planningWindowLabel(dataset);
      const rows = dataset.employees.map((employee) => {
        const availableHours = Math.max(
          0,
          employee.capacityHours - employee.unavailableHours - employee.committedHours
        );
        const skills = employee.skills.length
          ? employee.skills.map((skill) => skill.name).join(', ')
          : 'No skills recorded';
        return `- **${employee.name}** — ${employee.role}; ${availableHours} h available in ${periodLabel}; ${skills}`;
      });
      return [`**${dataset.teamName} members**`, `As of: ${this.formatFullDate(dataset.asOfDate)}`, '', ...rows].join(
        '\n'
      );
    }

    if (intent.type === 'SKILL_SEARCH') {
      const requestedSkill = intent.skill || this.findSkillInMessage(dataset, message);
      if (!requestedSkill)
        return 'I could not identify a catalogued skill in that question. Try naming a technology or capability from the current team profile.';

      const candidates = findSkillCandidates(dataset, requestedSkill);
      if (!candidates.length)
        return `I could not find a team member with **${requestedSkill}** in the current skill data.`;

      const rows = candidates.map((c) =>
        [
          `- **${c.employeeName}** — ${c.level.toLowerCase()}, ${c.yearsExperience} years of experience`,
          `  ${c.availableHours} h available in ${this.planningWindowLabel(dataset)}${c.currentWorkItemId ? `; currently assigned to **${c.currentWorkItemId}** (${c.currentPriority} priority)` : ''}`
        ].join('\n')
      );
      return [
        `**${requestedSkill} skill match — ${dataset.teamName}**`,
        '',
        ...rows,
        '',
        `Best match: **${candidates[0].employeeName}**. Validate availability before assigning this person.`,
        planningDataNote
      ].join('\n');
    }

    if (intent.type === 'CAPACITY') {
      const c = calculateCapacity(dataset, this.epicId);
      const gap = `${Math.abs(c.capacityGapHours)} h ${c.capacityGapHours < 0 ? 'short' : 'surplus'}`;
      return [
        `**${dataset.teamName} capacity evidence**`,
        `As of: ${this.formatFullDate(dataset.asOfDate)}`,
        `Planning window: ${this.planningWindowLabel(dataset)}`,
        '',
        `- ${c.totalCapacityHours} h gross - ${c.unavailableHours} h unavailable - ${c.committedHours} h committed = **${c.availableHours} h available**`,
        `- ${this.epicId} remaining effort: **${c.requiredHours} h**`,
        `- Capacity gap for this planning window: **${gap}**`,
        '',
        'These aggregate hours do not imply date-level availability before the planning-window end date.',
        planningDataNote
      ].join('\n');
    }

    const plan = buildDeliveryPlan(dataset, this.epicId);

    if (intent.type === 'RECOMMENDATIONS') {
      return [
        `**Recommended recovery options — ${plan.teamName}**`,
        '',
        'These are alternatives for manager review, not automatic or cumulative assignments.',
        '',
        ...plan.recommendations.map((r, i) => `${i + 1}. **${r.title}**\n   ${r.rationale}\n   Impact: ${r.impact}`),
        '',
        planningDataNote
      ].join('\n');
    }

    const assessment = validateDeliveryAssessment(dataset, plan, this.epicId, {
      requestedTargetDate: intent.type === 'DELIVERY_PLAN' ? intent.requestedTargetDate : undefined,
      requestKind: intent.type === 'DELIVERY_FORECAST' ? 'DELIVERY_FORECAST' : 'TARGET_DATE'
    });
    const canonicalResponse = renderDeliveryAssessment(assessment);
    const reviewed = await reviewAndGroundResponse(canonicalResponse, assessment, this.responseReviewer);
    return `${reviewed.response}\n\n${planningDataNote}`;
  }

  private findSkillInMessage(dataset: PlanningDataset, message: string): string | undefined {
    const normalizedMessage = message.toLowerCase();
    return [...new Set(dataset.employees.flatMap((employee) => employee.skills.map((skill) => skill.name)))]
      .sort((a, b) => b.length - a.length)
      .find((skill) => normalizedMessage.includes(skill.toLowerCase()));
  }

  private planningWindowLabel(dataset: PlanningDataset): string {
    if (!dataset.planningWindow) return 'planning window not configured';
    return `${this.formatFullDate(dataset.planningWindow.startDate)} to ${this.formatFullDate(dataset.planningWindow.endDate)}`;
  }

  private formatFullDate(value: string | undefined): string {
    if (!value) return 'not configured';
    return `${this.formatDate(value, true)} (${value})`;
  }

  private formatDate(value: string, includeYear = false): string {
    return new Intl.DateTimeFormat('en', {
      month: 'short',
      day: 'numeric',
      ...(includeYear ? { year: 'numeric' as const } : {}),
      timeZone: 'UTC'
    }).format(new Date(`${value}T00:00:00Z`));
  }
}
