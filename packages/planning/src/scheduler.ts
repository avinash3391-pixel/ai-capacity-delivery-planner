import type {
  DeliverySchedule,
  Employee,
  PlanningDataset,
  ScheduledWorkItem,
  SkillFeasibility,
  WorkItem
} from '@planner/domain';
import { calendarFor } from './calendar.js';
import { dailyCapacity, epicWorkItems, isOpenWork, usesAggregateCapacity } from './capacity.js';
import { addDays, isIsoDate, roundHours } from './dates.js';
import { priorityRank } from './skills.js';

const HORIZON_DAYS = 365;
const EPSILON = 1e-6;

interface Segment {
  item: WorkItem;
  employeeId: string;
  remaining: number;
  scheduled: number;
  isEpic: boolean;
  started?: string;
  finished?: string;
}

interface ItemState {
  item: WorkItem;
  isEpic: boolean;
  segments: Segment[];
  earliestStart?: string;
  waitingOn: string[];
  unschedulableReason?: string;
  finished?: string;
}

function schedulingOrder(a: Segment, b: Segment): number {
  const targetA = isIsoDate(a.item.targetDate) ? a.item.targetDate : '9999-12-31';
  const targetB = isIsoDate(b.item.targetDate) ? b.item.targetDate : '9999-12-31';
  return (
    targetA.localeCompare(targetB) ||
    priorityRank[b.item.priority] - priorityRank[a.item.priority] ||
    a.item.id.localeCompare(b.item.id)
  );
}

function buildSegments(dataset: PlanningDataset, epicId: string, feasibility: SkillFeasibility): ItemState[] {
  const epicIds = new Set(epicWorkItems(dataset, epicId).items.map((item) => item.id));
  const aggregateCovered = new Set(
    dataset.aggregateCommitmentsIncludeTrackedWork
      ? dataset.employees.filter(usesAggregateCapacity).map((employee) => employee.id)
      : []
  );
  const states: ItemState[] = [];

  for (const item of dataset.workItems.filter(isOpenWork)) {
    const isEpic = epicIds.has(item.id);
    if (item.remainingHours <= 0) continue;
    if (item.assignedEmployeeId && aggregateCovered.has(item.assignedEmployeeId)) continue;
    const state: ItemState = { item, isEpic, segments: [], waitingOn: [] };

    if (isEpic) {
      const allocation = feasibility.items.find((entry) => entry.workItemId === item.id);
      const parts = allocation?.allocations ?? [];
      for (const part of parts) {
        state.segments.push({ item, employeeId: part.employeeId, remaining: part.hours, scheduled: 0, isEpic });
      }
      const leftover = allocation?.unallocatedHours ?? item.remainingHours;
      if (leftover > EPSILON) {
        const target =
          state.segments[0] ??
          (allocation?.qualifiedEmployeeIds[0]
            ? { item, employeeId: allocation.qualifiedEmployeeIds[0], remaining: 0, scheduled: 0, isEpic }
            : undefined);
        if (target) {
          if (!state.segments.includes(target)) state.segments.push(target);
          target.remaining += leftover;
        } else {
          state.unschedulableReason = 'no qualified person';
        }
      }
    } else if (item.assignedEmployeeId) {
      state.segments.push({
        item,
        employeeId: item.assignedEmployeeId,
        remaining: item.remainingHours,
        scheduled: 0,
        isEpic
      });
    } else {
      continue;
    }
    states.push(state);
  }
  return states;
}

function resolveExternalStart(dataset: PlanningDataset, state: ItemState, startDate: string): void {
  let earliest = startDate;
  for (const id of state.item.dependencyIds) {
    const dependency = dataset.dependencies.find((entry) => entry.id === id);
    if (!dependency || dependency.status === 'DONE') continue;
    if (!isIsoDate(dependency.forecastDate)) {
      state.waitingOn.push(dependency.id);
      state.unschedulableReason ??= `${dependency.name} has no forecast date`;
      continue;
    }
    if (dependency.forecastDate > earliest) earliest = dependency.forecastDate;
    if (dependency.forecastDate > startDate) state.waitingOn.push(dependency.id);
  }
  state.earliestStart = earliest;
}

function internalBlockers(state: ItemState, states: ItemState[]): ItemState[] {
  const ids = new Set([...state.item.dependencyIds, ...(state.item.blockedByWorkItemIds ?? [])]);
  return states.filter((other) => other !== state && ids.has(other.item.id));
}

export type CapacityLookup = Map<string, Map<string, number>>;

/** Net working hours per person per day; independent of work-item effort, so it can be reused across runs. */
export function buildCapacityLookup(
  dataset: PlanningDataset,
  startDate: string,
  endDate = addDays(startDate, HORIZON_DAYS)
): CapacityLookup {
  const employees: Employee[] = dataset.employees;
  const calendar = calendarFor(dataset);
  const byPerson: CapacityLookup = new Map();
  for (const employee of employees) {
    const days = new Map<string, number>();
    if (usesAggregateCapacity(employee)) {
      const window = dataset.planningWindow;
      const working = dailyCapacity({ ...employee, capacityHours: undefined }, startDate, endDate, calendar).filter(
        (day) => day.grossHours > 0 && day.holidayHours === 0
      );
      const windowDays = window
        ? working.filter((day) => day.date >= window.startDate && day.date <= window.endDate).length
        : working.length;
      const net = Math.max(
        0,
        (employee.capacityHours ?? 0) - (employee.unavailableHours ?? 0) - (employee.committedHours ?? 0)
      );
      const perDay = windowDays ? net / windowDays : 0;
      for (const day of working) days.set(day.date, perDay);
    } else {
      for (const day of dailyCapacity(employee, startDate, endDate, calendar)) days.set(day.date, day.netHours);
    }
    byPerson.set(employee.id, days);
  }
  return byPerson;
}

/** Deterministic list schedule: each person works ready items in target-date order, then priority. */
export function buildSchedule(
  dataset: PlanningDataset,
  epicId: string,
  startDate: string,
  feasibility: SkillFeasibility,
  horizonDays = HORIZON_DAYS,
  capacity: CapacityLookup = buildCapacityLookup(dataset, startDate, addDays(startDate, horizonDays))
): DeliverySchedule {
  const horizonEndDate = addDays(startDate, horizonDays);
  const states = buildSegments(dataset, epicId, feasibility);
  for (const state of states) resolveExternalStart(dataset, state, startDate);
  const segments = states.flatMap((state) => (state.unschedulableReason ? [] : state.segments));
  const stateOf = new Map(
    segments.map((segment) => [segment, states.find((state) => state.segments.includes(segment))])
  );
  const lastSegmentBefore = new Map<Segment, Segment | undefined>();

  for (let day = startDate; day <= horizonEndDate; day = addDays(day, 1)) {
    if (segments.every((segment) => segment.remaining <= EPSILON)) break;
    for (const employee of dataset.employees) {
      let available = capacity.get(employee.id)?.get(day) ?? 0;
      if (available <= EPSILON) continue;
      const ready = segments
        .filter((segment) => {
          if (segment.employeeId !== employee.id || segment.remaining <= EPSILON) return false;
          const state = stateOf.get(segment);
          if (!state?.earliestStart || state.earliestStart > day) return false;
          return internalBlockers(state, states).every(
            (blocker) => blocker.finished !== undefined && blocker.finished < day
          );
        })
        .sort(schedulingOrder);
      let previous: Segment | undefined;
      for (const segment of ready) {
        if (available <= EPSILON) break;
        const work = Math.min(available, segment.remaining);
        if (!segment.started) {
          segment.started = day;
          const prior = segments
            .filter(
              (other) =>
                other.employeeId === employee.id && other.finished && other.finished <= day && other !== segment
            )
            .sort((a, b) => (b.finished ?? '').localeCompare(a.finished ?? ''))[0];
          lastSegmentBefore.set(segment, previous ?? prior);
        }
        segment.remaining -= work;
        segment.scheduled += work;
        available -= work;
        if (segment.remaining <= EPSILON) {
          segment.remaining = 0;
          segment.finished = day;
          const state = stateOf.get(segment);
          if (state && state.segments.every((part) => part.remaining <= EPSILON)) state.finished = day;
        }
        previous = segment;
      }
    }
  }

  const items: ScheduledWorkItem[] = states.map((state) => {
    const started = state.segments
      .map((segment) => segment.started)
      .filter(isIsoDate)
      .sort();
    const remaining = state.unschedulableReason
      ? state.item.remainingHours
      : state.segments.reduce((sum, segment) => sum + segment.remaining, 0);
    const primary = state.segments[0];
    const employee = dataset.employees.find((entry) => entry.id === primary?.employeeId);
    const finishDate = remaining <= EPSILON ? state.finished : undefined;
    return {
      workItemId: state.item.id,
      employeeId: primary?.employeeId,
      employeeName: employee?.name,
      isEpicWork: state.isEpic,
      priority: state.item.priority,
      targetDate: state.item.targetDate,
      earliestStartDate: state.earliestStart ?? startDate,
      startDate: started[0],
      finishDate,
      scheduledHours: roundHours(state.segments.reduce((sum, segment) => sum + segment.scheduled, 0)),
      unscheduledHours: roundHours(remaining),
      waitingOn: state.waitingOn,
      isLate: !finishDate || (isIsoDate(state.item.targetDate) && finishDate > state.item.targetDate)
    };
  });

  const epicItems = items.filter((item) => item.isEpicWork);
  const isComplete = epicItems.every((item) => item.finishDate !== undefined);
  const completionDate = isComplete
    ? (epicItems
        .map((item) => item.finishDate)
        .filter(isIsoDate)
        .sort()
        .at(-1) ?? startDate)
    : undefined;

  const assumptions = [
    'Each person works on ready items in target-date order, then by priority.',
    'Unassigned epic work is staffed as in the skill allocation; any shortfall stays with the first qualified person.',
    'External dependencies become available on their forecast date.'
  ];
  if (dataset.planningWindow) {
    assumptions.push(
      `Capacity after ${dataset.planningWindow.endDate} repeats the normal working pattern with no further known leave.`
    );
  }

  return {
    startDate,
    horizonEndDate,
    completionDate,
    isComplete,
    items,
    criticalPath: traceCriticalPath(states, segments, lastSegmentBefore, completionDate),
    assumptions
  };
}

function traceCriticalPath(
  states: ItemState[],
  segments: Segment[],
  lastSegmentBefore: Map<Segment, Segment | undefined>,
  completionDate: string | undefined
): string[] {
  const finalState = states
    .filter((state) => state.isEpic && state.finished === completionDate && completionDate)
    .sort((a, b) => priorityRank[b.item.priority] - priorityRank[a.item.priority])[0];
  if (!finalState) return [];
  const path: string[] = [];
  let segment: Segment | undefined = finalState.segments
    .filter((entry) => entry.finished === completionDate)
    .sort((a, b) => (a.started ?? '').localeCompare(b.started ?? ''))[0];
  for (let guard = 0; segment && guard < 6; guard++) {
    path.unshift(segment.item.id);
    const state = states.find((entry) => entry.segments.includes(segment as Segment));
    if (state?.waitingOn.length && state.earliestStart === segment.started) {
      path.unshift(...state.waitingOn.filter((id) => !path.includes(id)));
      break;
    }
    const predecessor: Segment | undefined = lastSegmentBefore.get(segment);
    segment =
      predecessor && segments.includes(predecessor) && !path.includes(predecessor.item.id) ? predecessor : undefined;
  }
  return path;
}
