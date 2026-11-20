import type {
  AssessmentWindow,
  DeliverySchedule,
  PlanningDataset,
  Risk,
  SkillFeasibility,
  TeamCapacity,
  WorkItem
} from '@planner/domain';
import { epicWorkItems, isOpenWork } from './capacity.js';
import { daysBetween, formatHours, formatShortDate, isIsoDate } from './dates.js';
import { canonicalSkill, priorityRank, qualifiesFor } from './skills.js';

export interface RiskContext {
  dataset: PlanningDataset;
  epicId: string;
  epic?: WorkItem;
  epicItems: WorkItem[];
  window: AssessmentWindow;
  team: TeamCapacity;
  feasibility: SkillFeasibility;
  schedule?: DeliverySchedule;
  asOfDate: string;
  targetDate?: string;
}

export interface RiskRule {
  id: string;
  evaluate(context: RiskContext): Risk[];
}

const AGING_THRESHOLD_DAYS = 30;
const UTILIZATION_THRESHOLD = 0.95;
const MEETING_LOAD_THRESHOLD = 0.3;

export function windowLabel(window: AssessmentWindow): string {
  return `${formatShortDate(window.startDate)}-${formatShortDate(window.endDate)}`;
}

const isUrgent = (item: WorkItem) => priorityRank[item.priority] >= priorityRank.HIGH;

export const riskRules: RiskRule[] = [
  {
    id: 'meeting-overload',
    evaluate: ({ dataset, window }) => {
      const load = dataset.teamMeetingLoadHoursPerDay ?? 0;
      return load > window.hoursPerWorkday * MEETING_LOAD_THRESHOLD
        ? [
            {
              code: 'MEETING_OVERLOAD',
              severity: 'MEDIUM',
              message: `Meetings take ${formatHours(load)} of each ${formatHours(window.hoursPerWorkday)} working day on average across the team.`
            }
          ]
        : [];
    }
  },
  {
    id: 'epic-missing',
    evaluate: ({ epic, epicId }) =>
      epic ? [] : [{ code: 'DATA_QUALITY', severity: 'HIGH', message: `Epic ${epicId} was not found.` }]
  },
  {
    id: 'skill-capacity',
    evaluate: (context) =>
      context.feasibility.groups
        .filter((group) => group.shortfallHours > 0 && group.qualifiedPeople.length > 0)
        .map((group) => ({
          code: 'SKILL_CAPACITY_GAP',
          severity: 'HIGH',
          message: `${group.key} work needs ${formatHours(group.demandHours)} but the qualified people (${group.qualifiedPeople
            .map((person) => person.employeeName)
            .join(
              ', '
            )}) can cover ${formatHours(group.allocatedHours)} in ${windowLabel(context.window)}: ${formatHours(
            group.shortfallHours
          )} short.`,
          workItemIds: group.workItemIds,
          employeeIds: group.qualifiedPeople.map((person) => person.employeeId)
        }))
  },
  {
    id: 'pooled-capacity',
    evaluate: ({ team, window }) =>
      team.pooledGapHours < 0
        ? [
            {
              code: 'CAPACITY_GAP',
              severity: 'HIGH',
              message: `Remaining epic work (${formatHours(team.demandHours)}) exceeds the team's available ${formatHours(
                team.totals.availableForEpicHours
              )} in ${windowLabel(window)} by ${formatHours(-team.pooledGapHours)}.`
            }
          ]
        : []
  },
  {
    id: 'skill-gap',
    evaluate: (context) => {
      const risks: Risk[] = context.feasibility.groups
        .filter((group) => group.qualifiedPeople.length === 0)
        .map((group) => ({
          code: 'SKILL_GAP',
          severity: 'HIGH',
          message: `No team member has ${group.key} at intermediate level or above for ${formatHours(group.demandHours)} of work.`,
          workItemIds: group.workItemIds
        }));
      for (const skill of context.epic?.requiredSkills ?? []) {
        const covered = context.dataset.employees.some((employee) => qualifiesFor(employee, [skill]));
        const reported = risks.some((risk) => risk.message.includes(canonicalSkill(skill)));
        if (!covered && !reported) {
          risks.push({
            code: 'SKILL_GAP',
            severity: 'HIGH',
            message: `No team member has ${canonicalSkill(skill)} at intermediate level or above.`,
            workItemId: context.epicId
          });
        }
      }
      return risks;
    }
  },
  {
    id: 'single-point-of-failure',
    evaluate: (context) => {
      const skills = new Set<string>([
        ...(context.epic?.requiredSkills ?? []).map(canonicalSkill),
        ...context.epicItems.flatMap((item) => item.requiredSkills.map(canonicalSkill))
      ]);
      return [...skills].flatMap((skill): Risk[] => {
        const qualified = context.dataset.employees.filter((employee) => qualifiesFor(employee, [skill]));
        return qualified.length === 1
          ? [
              {
                code: 'SINGLE_POINT_OF_FAILURE',
                severity: 'MEDIUM',
                message: `${skill} depends on one qualified person (${qualified[0].name}).`,
                employeeIds: [qualified[0].id],
                workItemIds: context.epicItems
                  .filter((item) => item.requiredSkills.some((required) => canonicalSkill(required) === skill))
                  .map((item) => item.id)
              }
            ]
          : [];
      });
    }
  },
  {
    id: 'overallocation',
    evaluate: (context) =>
      context.team.people
        .filter((person) => person.overallocatedHours > 0)
        .map((person) => {
          const holdsUrgent = context.epicItems.some(
            (item) => item.assignedEmployeeId === person.employeeId && isUrgent(item)
          );
          return {
            code: 'OVERALLOCATION',
            severity: holdsUrgent ? 'HIGH' : 'MEDIUM',
            message: `${person.employeeName} is assigned ${formatHours(
              person.otherAssignedHours + person.epicAssignedHours
            )} of work but has ${formatHours(person.netCapacityHours)} of capacity in ${windowLabel(context.window)} (${formatHours(
              person.overallocatedHours
            )} over).`,
            employeeIds: [person.employeeId]
          } satisfies Risk;
        })
  },
  {
    id: 'high-utilization',
    evaluate: (context) =>
      context.team.people.flatMap((person): Risk[] => {
        const allocated = context.feasibility.items.reduce(
          (sum, item) =>
            sum +
            item.allocations
              .filter((part) => part.employeeId === person.employeeId)
              .reduce((total, part) => total + part.hours, 0),
          0
        );
        const supply = person.availableForEpicHours;
        return supply > 0 && allocated / supply >= UTILIZATION_THRESHOLD
          ? [
              {
                code: 'HIGH_UTILIZATION',
                severity: 'MEDIUM',
                message: `${person.employeeName} has no slack: ${formatHours(allocated)} of ${formatHours(
                  supply
                )} available hours are needed for epic work.`,
                employeeIds: [person.employeeId]
              }
            ]
          : [];
      })
  },
  {
    id: 'dependency-late',
    evaluate: (context) => {
      const ids = new Set([
        ...(context.epic?.dependencyIds ?? []),
        ...context.epicItems.flatMap((item) => item.dependencyIds)
      ]);
      const workItemIds = new Set(context.dataset.workItems.map((item) => item.id));
      return [...ids]
        .filter((id) => !workItemIds.has(id))
        .flatMap((id): Risk[] => {
          const dependency = context.dataset.dependencies.find((entry) => entry.id === id);
          const affected = context.epicItems.filter((item) => item.dependencyIds.includes(id)).map((item) => item.id);
          if (!dependency) {
            return [
              {
                code: 'DATA_QUALITY',
                severity: 'MEDIUM',
                dependencyId: id,
                message: `Dependency ${id} is referenced but missing.`
              }
            ];
          }
          if (dependency.status === 'DONE') return [];
          if (!isIsoDate(dependency.forecastDate) || !isIsoDate(dependency.requiredDate)) {
            return [
              {
                code: 'DATA_QUALITY',
                severity: 'MEDIUM',
                dependencyId: id,
                workItemIds: affected,
                message: `${dependency.name} has no usable required or forecast date.`
              }
            ];
          }
          if (dependency.status !== 'LATE' && dependency.forecastDate <= dependency.requiredDate) return [];
          return [
            {
              code: 'DEPENDENCY_LATE',
              severity: 'HIGH',
              dependencyId: id,
              workItemIds: affected,
              message: `${dependency.name} (${dependency.ownerTeam}) is required by ${formatShortDate(
                dependency.requiredDate
              )} but forecast for ${formatShortDate(dependency.forecastDate)}${
                affected.length ? `, delaying ${affected.join(', ')}` : ''
              }.`
            }
          ];
        });
    }
  },
  {
    id: 'blocked-work',
    evaluate: (context) =>
      context.epicItems
        .filter((item) => item.status === 'BLOCKED')
        .map((item) => ({
          code: 'BLOCKED_WORK',
          severity: isUrgent(item) ? 'HIGH' : 'MEDIUM',
          workItemId: item.id,
          message: `${item.id} (${item.title}) is blocked with ${formatHours(item.remainingHours)} remaining.`
        }))
  },
  {
    id: 'overdue-work',
    evaluate: (context) =>
      context.dataset.workItems
        .filter((item) => isOpenWork(item) && isIsoDate(item.targetDate) && item.targetDate < context.asOfDate)
        .map((item) => ({
          code: 'OVERDUE_WORK',
          severity: item.priority === 'CRITICAL' ? 'HIGH' : 'MEDIUM',
          workItemId: item.id,
          message: `${item.id} was due ${formatShortDate(item.targetDate)} and is still open (${formatHours(item.remainingHours)} remaining).`
        }))
  },
  {
    id: 'missing-estimate',
    evaluate: (context) =>
      context.epicItems
        .filter((item) => item.remainingHours === 0)
        .map((item) => ({
          code: 'MISSING_ESTIMATE',
          severity: 'MEDIUM',
          workItemId: item.id,
          message: `${item.id} is open but has no remaining estimate, so its effort is not counted.`
        }))
  },
  {
    id: 'aging-work',
    evaluate: (context) =>
      context.dataset.workItems
        .filter(
          (item) =>
            isOpenWork(item) &&
            item.status === 'IN_PROGRESS' &&
            isIsoDate(item.startedDate) &&
            daysBetween(item.startedDate, context.asOfDate) > AGING_THRESHOLD_DAYS
        )
        .map((item) => ({
          code: 'AGING_WORK',
          severity: 'LOW',
          workItemId: item.id,
          message: `${item.id} has been in progress for ${daysBetween(item.startedDate ?? context.asOfDate, context.asOfDate)} days.`
        }))
  },
  {
    id: 'repeated-carry-over',
    evaluate: (context) =>
      context.dataset.workItems
        .filter((item) => isOpenWork(item) && (item.carryOverCount ?? 0) >= 2)
        .map((item) => ({
          code: 'REPEATED_CARRY_OVER',
          severity: 'MEDIUM',
          workItemId: item.id,
          message: `${item.id} has carried over ${item.carryOverCount} sprints in a row.`
        }))
  },
  {
    id: 'scope-creep',
    evaluate: (context) => {
      const sprint = context.dataset.sprints?.find((entry) => entry.name === context.dataset.currentSprintName);
      if (!sprint) return [];
      const added = context.epicItems.filter(
        (item) => isIsoDate(item.createdDate) && item.createdDate > sprint.startDate
      );
      if (!added.length) return [];
      return [
        {
          code: 'SCOPE_CREEP',
          severity: 'MEDIUM',
          workItemIds: added.map((item) => item.id),
          message: `${added.length} item(s) totalling ${formatHours(
            added.reduce((sum, item) => sum + item.remainingHours, 0)
          )} were added after ${sprint.name} started on ${formatShortDate(sprint.startDate)}.`
        }
      ];
    }
  },
  {
    id: 'leave-conflict',
    evaluate: (context) =>
      context.epicItems
        .filter((item) => isUrgent(item) && item.assignedEmployeeId)
        .flatMap((item): Risk[] => {
          const employee = context.dataset.employees.find((entry) => entry.id === item.assignedEmployeeId);
          const leave = employee?.leavePeriods?.filter(
            (period) => period.startDate <= context.window.endDate && period.endDate >= context.window.startDate
          );
          if (!employee || !leave?.length) return [];
          return [
            {
              code: 'LEAVE_CONFLICT',
              severity: 'LOW',
              workItemId: item.id,
              employeeIds: [employee.id],
              message: `${employee.name} owns ${item.id} (${item.priority}) and has leave ${leave
                .map((period) => `${formatShortDate(period.startDate)}-${formatShortDate(period.endDate)}`)
                .join(', ')}.`
            }
          ];
        })
  },
  {
    id: 'assignee-skill-mismatch',
    evaluate: (context) =>
      context.dataset.workItems
        .filter((item) => isOpenWork(item) && item.assignedEmployeeId && item.requiredSkills.length)
        .flatMap((item): Risk[] => {
          const employee = context.dataset.employees.find((entry) => entry.id === item.assignedEmployeeId);
          if (!employee || qualifiesFor(employee, item.requiredSkills)) return [];
          return [
            {
              code: 'ASSIGNEE_SKILL_MISMATCH',
              severity: 'MEDIUM',
              workItemId: item.id,
              employeeIds: [employee.id],
              message: `${employee.name} is assigned ${item.id} but is not recorded at intermediate level in ${item.requiredSkills
                .map(canonicalSkill)
                .join(' + ')}.`
            }
          ];
        })
  },
  {
    id: 'schedule-slip',
    evaluate: (context) => {
      const { schedule, targetDate } = context;
      if (!schedule || !isIsoDate(targetDate)) return [];
      if (!schedule.completionDate) {
        const unscheduled = schedule.items.filter((item) => item.isEpicWork && item.unscheduledHours > 0);
        return [
          {
            code: 'SCHEDULE_SLIP',
            severity: 'HIGH',
            workItemIds: unscheduled.map((item) => item.workItemId),
            message: `The epic cannot be scheduled to completion: ${unscheduled.map((item) => item.workItemId).join(', ')} cannot be staffed or started.`
          }
        ];
      }
      if (schedule.completionDate <= targetDate) return [];
      return [
        {
          code: 'SCHEDULE_SLIP',
          severity: 'HIGH',
          workItemIds: schedule.criticalPath,
          message: `The earliest calculable completion is ${formatShortDate(schedule.completionDate)}, after the ${formatShortDate(
            targetDate
          )} target${schedule.criticalPath.length ? ` (driven by ${schedule.criticalPath.join(' -> ')})` : ''}.`
        }
      ];
    }
  }
];

const severityRank = { HIGH: 3, MEDIUM: 2, LOW: 1 } as const;

export function buildRiskContext(
  dataset: PlanningDataset,
  epicId: string,
  team: TeamCapacity,
  feasibility: SkillFeasibility,
  options: { schedule?: DeliverySchedule; targetDate?: string } = {}
): RiskContext {
  return {
    dataset,
    epicId,
    epic: dataset.workItems.find((item) => item.id === epicId),
    epicItems: epicWorkItems(dataset, epicId).items,
    window: team.window,
    team,
    feasibility,
    schedule: options.schedule,
    asOfDate: dataset.asOfDate ?? team.window.startDate,
    targetDate: options.targetDate
  };
}

export function detectRisks(context: RiskContext): Risk[] {
  return riskRules
    .flatMap((rule) => rule.evaluate(context))
    .map((risk, index) => ({ risk, index }))
    .sort((a, b) => severityRank[b.risk.severity] - severityRank[a.risk.severity] || a.index - b.index)
    .map(({ risk }) => risk);
}
