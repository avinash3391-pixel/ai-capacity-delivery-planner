import type {
  AssessmentWindow,
  CapacitySummary,
  Employee,
  PersonCapacity,
  PlanningDataset,
  TeamCapacity,
  WorkItem
} from '@planner/domain';
import {
  calendarFor,
  isEmployeeActive,
  leaveHoursOn,
  weekdaysBetween,
  workingDaysBetween,
  type WorkCalendar
} from './calendar.js';
import { addDays, isIsoDate, maxDate, roundHours } from './dates.js';

export const DEFAULT_EPIC_ID = 'PDS-117632';

export interface DailyCapacity {
  date: string;
  grossHours: number;
  holidayHours: number;
  leaveHours: number;
  overheadHours: number;
  commitmentHours: number;
  netHours: number;
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Starts at the later of the as-of date and window start; ends at the target, else the window end. */
export function resolveAssessmentWindow(dataset: PlanningDataset, endDate?: string): AssessmentWindow {
  const startDate =
    maxDate(dataset.asOfDate, dataset.planningWindow?.startDate) ??
    dataset.asOfDate ??
    dataset.planningWindow?.startDate ??
    todayIso();
  const candidateEnd = isIsoDate(endDate) ? endDate : (dataset.planningWindow?.endDate ?? addDays(startDate, 27));
  const end = candidateEnd < startDate ? startDate : candidateEnd;
  const calendar = calendarFor(dataset);
  return {
    startDate,
    endDate: end,
    workingDays: workingDaysBetween(startDate, end, calendar).length,
    hoursPerWorkday: calendar.hoursPerWorkday
  };
}

export function isOpenWork(item: WorkItem): boolean {
  return item.status !== 'DONE' && !item.deferredTo && item.type !== 'EPIC' && item.type !== 'INITIATIVE';
}

/** Child items of the epic; datasets without parent links are assumed to be scoped to the epic already. */
export function epicWorkItems(dataset: PlanningDataset, epicId: string): { items: WorkItem[]; inferred: boolean } {
  const linked = dataset.workItems.filter((item) => item.parentWorkItemId === epicId);
  if (linked.length) return { items: linked.filter(isOpenWork), inferred: false };
  return { items: dataset.workItems.filter((item) => item.id !== epicId && isOpenWork(item)), inferred: true };
}

export function usesAggregateCapacity(employee: Employee): boolean {
  return employee.capacityHours !== undefined;
}

/** Epic work still needing capacity; work already inside reported aggregate commitments is excluded. */
export function epicDemandItems(dataset: PlanningDataset, epicId: string): WorkItem[] {
  const covered = new Set(
    dataset.aggregateCommitmentsIncludeTrackedWork
      ? dataset.employees.filter(usesAggregateCapacity).map((employee) => employee.id)
      : []
  );
  return epicWorkItems(dataset, epicId).items.filter(
    (item) => item.remainingHours > 0 && !(item.assignedEmployeeId && covered.has(item.assignedEmployeeId))
  );
}

export function dailyCapacity(
  employee: Employee,
  startDate: string,
  endDate: string,
  calendar: WorkCalendar
): DailyCapacity[] {
  const fullDay = calendar.hoursPerWorkday * (employee.fte ?? 1);
  const workingDates = new Set(workingDaysBetween(startDate, endDate, calendar, employee.location));
  const commitmentRates = (employee.commitments ?? []).map((commitment) => {
    const days = workingDaysBetween(commitment.startDate, commitment.endDate, calendar, employee.location).filter(
      (date) => isEmployeeActive(employee, date)
    );
    return { commitment, perDay: days.length ? commitment.hours / days.length : 0 };
  });

  return weekdaysBetween(startDate, endDate, calendar.workdaysPerWeek)
    .filter((date) => isEmployeeActive(employee, date))
    .map((date) => {
      if (!workingDates.has(date)) {
        return {
          date,
          grossHours: fullDay,
          holidayHours: fullDay,
          leaveHours: 0,
          overheadHours: 0,
          commitmentHours: 0,
          netHours: 0
        };
      }
      const leaveHours = leaveHoursOn(employee, date, fullDay);
      const afterLeave = fullDay - leaveHours;
      const overheadHours =
        afterLeave > 0
          ? Math.min(afterLeave, employee.recurringOverheadHoursPerDay ?? calendar.defaultOverheadHoursPerDay)
          : 0;
      const commitmentHours = Math.min(
        afterLeave - overheadHours,
        commitmentRates
          .filter(({ commitment }) => commitment.startDate <= date && commitment.endDate >= date)
          .reduce((sum, { perDay }) => sum + perDay, 0)
      );
      return {
        date,
        grossHours: fullDay,
        holidayHours: 0,
        leaveHours,
        overheadHours,
        commitmentHours,
        netHours: Math.max(0, afterLeave - overheadHours - commitmentHours)
      };
    });
}

/** Hours of an assigned item that fall inside the window, spread evenly over working days until its target date. */
export function assignedHoursInWindow(
  item: WorkItem,
  employee: Employee,
  window: AssessmentWindow,
  calendar: WorkCalendar
): number {
  const dueDate = isIsoDate(item.targetDate) ? item.targetDate : window.endDate;
  if (dueDate <= window.endDate) return item.remainingHours;
  const until = workingDaysBetween(window.startDate, dueDate, calendar, employee.location).length;
  const inside = workingDaysBetween(window.startDate, window.endDate, calendar, employee.location).length;
  return until ? (item.remainingHours * inside) / until : item.remainingHours;
}

export function calculatePersonCapacity(
  dataset: PlanningDataset,
  employee: Employee,
  window: AssessmentWindow,
  epicItemIds: Set<string>
): PersonCapacity {
  const calendar = calendarFor(dataset);
  const assigned = dataset.workItems.filter((item) => item.assignedEmployeeId === employee.id && isOpenWork(item));
  const aggregate = usesAggregateCapacity(employee);
  const trackedIncluded = aggregate && dataset.aggregateCommitmentsIncludeTrackedWork === true;
  const epicAssignedHours = assigned
    .filter((item) => epicItemIds.has(item.id))
    .reduce((sum, item) => sum + item.remainingHours, 0);
  const otherAssignedHours = trackedIncluded
    ? 0
    : assigned
        .filter((item) => !epicItemIds.has(item.id))
        .reduce((sum, item) => sum + assignedHoursInWindow(item, employee, window, calendar), 0);

  let base: Pick<
    PersonCapacity,
    | 'employeeId'
    | 'employeeName'
    | 'role'
    | 'mode'
    | 'workingDays'
    | 'grossHours'
    | 'holidayHours'
    | 'leaveHours'
    | 'overheadHours'
    | 'commitmentHours'
    | 'netCapacityHours'
  >;
  if (aggregate) {
    const gross = employee.capacityHours ?? 0;
    const unavailable = employee.unavailableHours ?? 0;
    const committed = employee.committedHours ?? 0;
    base = {
      employeeId: employee.id,
      employeeName: employee.name,
      role: employee.role,
      mode: 'AGGREGATE',
      workingDays: weekdaysBetween(window.startDate, window.endDate, calendar.workdaysPerWeek).length,
      grossHours: roundHours(gross),
      holidayHours: 0,
      leaveHours: roundHours(unavailable),
      overheadHours: 0,
      commitmentHours: roundHours(committed),
      netCapacityHours: roundHours(Math.max(0, gross - unavailable - committed))
    };
  } else {
    const days = dailyCapacity(employee, window.startDate, window.endDate, calendar);
    const sum = (key: keyof Omit<DailyCapacity, 'date'>) =>
      roundHours(days.reduce((total, day) => total + day[key], 0));
    base = {
      employeeId: employee.id,
      employeeName: employee.name,
      role: employee.role,
      mode: 'CALENDAR',
      workingDays: days.filter((day) => day.holidayHours === 0 && day.leaveHours === 0).length,
      grossHours: sum('grossHours'),
      holidayHours: sum('holidayHours'),
      leaveHours: sum('leaveHours'),
      overheadHours: sum('overheadHours'),
      commitmentHours: sum('commitmentHours'),
      netCapacityHours: sum('netHours')
    };
  }

  const other = roundHours(otherAssignedHours);
  const epicAssigned = trackedIncluded ? 0 : roundHours(epicAssignedHours);
  return {
    ...base,
    otherAssignedHours: other,
    epicAssignedHours: roundHours(epicAssignedHours),
    availableForEpicHours: roundHours(Math.max(0, base.netCapacityHours - other)),
    overallocatedHours: roundHours(Math.max(0, other + epicAssigned - base.netCapacityHours))
  };
}

export function calculateTeamCapacity(
  dataset: PlanningDataset,
  epicId = DEFAULT_EPIC_ID,
  window: AssessmentWindow = resolveAssessmentWindow(dataset)
): TeamCapacity {
  const { items, inferred } = epicWorkItems(dataset, epicId);
  const epicItemIds = new Set(items.map((item) => item.id));
  const people = dataset.employees.map((employee) => calculatePersonCapacity(dataset, employee, window, epicItemIds));
  const total = (key: keyof TeamCapacity['totals']) => roundHours(people.reduce((sum, person) => sum + person[key], 0));
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const demandFromItems = epicDemandItems(dataset, epicId).reduce((sum, item) => sum + item.remainingHours, 0);
  const demandHours = roundHours(items.length ? demandFromItems : (epic?.remainingHours ?? 0));
  const totals = {
    grossHours: total('grossHours'),
    holidayHours: total('holidayHours'),
    leaveHours: total('leaveHours'),
    overheadHours: total('overheadHours'),
    commitmentHours: total('commitmentHours'),
    otherAssignedHours: total('otherAssignedHours'),
    netCapacityHours: total('netCapacityHours'),
    availableForEpicHours: total('availableForEpicHours')
  };

  const assumptions: string[] = [];
  if (inferred && items.length) {
    assumptions.push('Work items are not linked to the epic, so all open work items are treated as epic work.');
  }
  if (!items.length)
    assumptions.push('No child work items were found, so the epic remaining estimate is used as demand.');
  if (people.some((person) => person.mode === 'AGGREGATE')) {
    assumptions.push(
      dataset.aggregateCommitmentsIncludeTrackedWork
        ? 'Reported committed hours are assumed to include Jira-tracked work.'
        : 'Reported committed hours are assumed to exclude Jira-tracked work.'
    );
  }
  if (people.some((person) => person.otherAssignedHours > 0)) {
    assumptions.push('Other assigned work is spread evenly across working days until its target date.');
  }

  return {
    epicId,
    window,
    people,
    totals,
    demandHours,
    pooledGapHours: roundHours(totals.availableForEpicHours - demandHours),
    assumptions
  };
}

export function toCapacitySummary(team: TeamCapacity): CapacitySummary {
  const { totals } = team;
  return {
    totalCapacityHours: totals.grossHours,
    unavailableHours: roundHours(totals.holidayHours + totals.leaveHours + totals.overheadHours),
    committedHours: roundHours(totals.commitmentHours + totals.otherAssignedHours),
    availableHours: totals.availableForEpicHours,
    requiredHours: team.demandHours,
    capacityGapHours: team.pooledGapHours
  };
}

/** Pooled team capacity for the full planning window. */
export function calculateCapacity(dataset: PlanningDataset, epicId = DEFAULT_EPIC_ID): CapacitySummary {
  return toCapacitySummary(calculateTeamCapacity(dataset, epicId));
}

/** Readable equation whose terms reconcile exactly with the reported totals. */
export function capacityEquation(team: TeamCapacity): string {
  const { totals } = team;
  const terms: [number, string][] = [
    [totals.holidayHours, 'holidays'],
    [totals.leaveHours, 'leave'],
    [totals.overheadHours, 'recurring overhead'],
    [totals.commitmentHours, 'other commitments'],
    [totals.otherAssignedHours, 'other assigned work']
  ];
  const deductions = terms
    .filter(([hours]) => hours > 0)
    .map(([hours, label]) => ` - ${formatEquationHours(hours)} ${label}`)
    .join('');
  return `${formatEquationHours(totals.grossHours)} gross${deductions} = ${formatEquationHours(totals.availableForEpicHours)} available`;
}

function formatEquationHours(value: number): string {
  const rounded = roundHours(value);
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} h`;
}
