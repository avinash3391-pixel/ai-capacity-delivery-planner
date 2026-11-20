import { scenarioOperationSchema } from '@planner/domain';
import type { Employee, PlanningDataset, ScenarioOperation, ScenarioOperationInput, WorkItem } from '@planner/domain';
import { addDays, isIsoDate, roundHours } from './dates.js';
import { priorityRank } from './skills.js';

export class ScenarioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScenarioError';
  }
}

function requireWorkItem(dataset: PlanningDataset, id: string): WorkItem {
  const item = dataset.workItems.find((entry) => entry.id === id);
  if (!item) throw new ScenarioError(`Work item ${id} does not exist.`);
  return item;
}

function requireEmployee(dataset: PlanningDataset, id: string): Employee {
  const employee = dataset.employees.find((entry) => entry.id === id);
  if (!employee) throw new ScenarioError(`Employee ${id} does not exist.`);
  return employee;
}

/** Keeps the parent epic's remaining estimate reconciled with its child items. */
function adjustParent(dataset: PlanningDataset, item: WorkItem, deltaHours: number): void {
  if (!item.parentWorkItemId || deltaHours === 0) return;
  const parent = dataset.workItems.find((entry) => entry.id === item.parentWorkItemId);
  if (parent) parent.remainingHours = roundHours(Math.max(0, parent.remainingHours + deltaHours));
}

function deferItem(dataset: PlanningDataset, item: WorkItem, release: string): void {
  if (item.deferredTo || item.status === 'DONE') return;
  item.deferredTo = release;
  adjustParent(dataset, item, -item.remainingHours);
}

function applyOperation(dataset: PlanningDataset, operation: ScenarioOperation, sequence: number): void {
  switch (operation.kind) {
    case 'DEFER_WORK': {
      deferItem(dataset, requireWorkItem(dataset, operation.workItemId), operation.release ?? 'next release');
      return;
    }
    case 'REASSIGN_WORK': {
      const item = requireWorkItem(dataset, operation.workItemId);
      const employee = requireEmployee(dataset, operation.employeeId);
      item.assignedEmployeeId = employee.id;
      item.assigneeName = employee.name;
      return;
    }
    case 'ADD_LEAVE': {
      if (operation.startDate > operation.endDate)
        throw new ScenarioError('Leave startDate must not be after endDate.');
      const employee = requireEmployee(dataset, operation.employeeId);
      employee.leavePeriods = [
        ...(employee.leavePeriods ?? []),
        { startDate: operation.startDate, endDate: operation.endDate, kind: 'SIMULATED' }
      ];
      return;
    }
    case 'REMOVE_PERSON': {
      requireEmployee(dataset, operation.employeeId);
      dataset.employees = dataset.employees.filter((employee) => employee.id !== operation.employeeId);
      for (const item of dataset.workItems) {
        if (item.assignedEmployeeId === operation.employeeId) {
          item.assignedEmployeeId = undefined;
          item.assigneeName = undefined;
        }
      }
      return;
    }
    case 'ADD_WORK': {
      const parent = operation.parentWorkItemId ? requireWorkItem(dataset, operation.parentWorkItemId) : undefined;
      for (let index = 1; index <= operation.count; index++) {
        const item: WorkItem = {
          id: `SCN-${sequence}-${index}`,
          title: `Scenario work item ${index} of ${operation.count}`,
          type: 'STORY',
          priority: operation.priority,
          estimateHours: operation.hoursEach,
          remainingHours: operation.hoursEach,
          requiredSkills: operation.requiredSkills,
          parentWorkItemId: parent?.id,
          targetDate: parent?.targetDate ?? 'unknown',
          status: 'NOT_STARTED',
          dependencyIds: [],
          source: { system: 'SCENARIO', kind: 'SIMULATED' }
        };
        dataset.workItems.push(item);
        adjustParent(dataset, item, item.remainingHours);
      }
      return;
    }
    case 'SHIFT_DEPENDENCY': {
      const dependency = dataset.dependencies.find((entry) => entry.id === operation.dependencyId);
      if (!dependency) throw new ScenarioError(`Dependency ${operation.dependencyId} does not exist.`);
      if (!isIsoDate(dependency.forecastDate))
        throw new ScenarioError(`Dependency ${dependency.id} has no forecast date.`);
      dependency.forecastDate = addDays(dependency.forecastDate, operation.days);
      if (dependency.status !== 'DONE' && isIsoDate(dependency.requiredDate)) {
        dependency.status = dependency.forecastDate > dependency.requiredDate ? 'LATE' : 'ON_TRACK';
      }
      return;
    }
    case 'SET_TARGET': {
      requireWorkItem(dataset, operation.workItemId).targetDate = operation.date;
      return;
    }
    case 'REDUCE_SCOPE': {
      const children = dataset.workItems
        .filter(
          (item) =>
            item.parentWorkItemId === operation.parentWorkItemId &&
            item.status !== 'DONE' &&
            !item.deferredTo &&
            priorityRank[item.priority] <= priorityRank[operation.maxPriority]
        )
        .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || b.remainingHours - a.remainingHours);
      const open = dataset.workItems
        .filter(
          (item) => item.parentWorkItemId === operation.parentWorkItemId && item.status !== 'DONE' && !item.deferredTo
        )
        .reduce((sum, item) => sum + item.remainingHours, 0);
      const goal = (open * operation.percent) / 100;
      let removed = 0;
      for (const item of children) {
        if (removed >= goal) break;
        removed += item.remainingHours;
        deferItem(dataset, item, 'scope reduction');
      }
      return;
    }
    case 'ADD_TEMPORARY_CAPACITY': {
      if (operation.startDate > operation.endDate)
        throw new ScenarioError('Capacity startDate must not be after endDate.');
      const hoursPerWorkday = dataset.planningWindow?.hoursPerWorkday ?? 8;
      dataset.employees.push({
        id: `temp-${sequence}`,
        name: operation.name,
        teamId: dataset.teamId,
        role: 'Temporary capacity (scenario)',
        skills: operation.skills.map((skill) => ({ ...skill, yearsExperience: 0, source: 'SIMULATED' as const })),
        fte: Math.min(1, operation.hoursPerDay / hoursPerWorkday),
        activeFrom: operation.startDate,
        activeTo: operation.endDate,
        source: { system: 'SCENARIO', kind: 'SIMULATED' }
      });
      return;
    }
    case 'CHANGE_ESTIMATE': {
      const item = requireWorkItem(dataset, operation.workItemId);
      const delta = operation.remainingHours - item.remainingHours;
      item.remainingHours = operation.remainingHours;
      adjustParent(dataset, item, delta);
      return;
    }
  }
}

/** Applies operations to a deep copy; the input dataset is never mutated. */
export function applyScenario(
  dataset: PlanningDataset,
  operations: readonly (ScenarioOperation | ScenarioOperationInput)[]
): PlanningDataset {
  const next = structuredClone(dataset);
  operations.forEach((input, index) => {
    const parsed = scenarioOperationSchema.safeParse(input);
    if (!parsed.success) {
      throw new ScenarioError(
        `Invalid scenario operation ${index + 1}: ${parsed.error.issues[0]?.message ?? 'unknown'}`
      );
    }
    applyOperation(next, parsed.data, index + 1);
  });
  return next;
}

export function describeOperation(operation: ScenarioOperation, dataset: PlanningDataset): string {
  const itemTitle = (id: string) => dataset.workItems.find((item) => item.id === id)?.title ?? id;
  const personName = (id: string) => dataset.employees.find((employee) => employee.id === id)?.name ?? id;
  switch (operation.kind) {
    case 'DEFER_WORK':
      return `Defer ${operation.workItemId} (${itemTitle(operation.workItemId)}) to ${operation.release ?? 'the next release'}`;
    case 'REASSIGN_WORK':
      return `Reassign ${operation.workItemId} to ${personName(operation.employeeId)}`;
    case 'ADD_LEAVE':
      return `${personName(operation.employeeId)} unavailable ${operation.startDate} to ${operation.endDate}`;
    case 'REMOVE_PERSON':
      return `${personName(operation.employeeId)} leaves the team`;
    case 'ADD_WORK':
      return `Add ${operation.count} ${operation.priority.toLowerCase()}-priority item(s) of ${operation.hoursEach} h`;
    case 'SHIFT_DEPENDENCY': {
      const name =
        dataset.dependencies.find((entry) => entry.id === operation.dependencyId)?.name ?? operation.dependencyId;
      return operation.days < 0
        ? `Pull ${name} forward by ${-operation.days} calendar day(s)`
        : `Delay ${name} by ${operation.days} calendar day(s)`;
    }
    case 'SET_TARGET':
      return `Move the ${operation.workItemId} target to ${operation.date}`;
    case 'REDUCE_SCOPE':
      return `Reduce ${operation.parentWorkItemId} scope by ${operation.percent}% (${operation.maxPriority.toLowerCase()} priority and below)`;
    case 'ADD_TEMPORARY_CAPACITY':
      return `Add ${operation.name} (${operation.skills.map((skill) => skill.name).join(', ')}) ${operation.startDate} to ${operation.endDate}`;
    case 'CHANGE_ESTIMATE':
      return `Change ${operation.workItemId} remaining estimate to ${operation.remainingHours} h`;
  }
}
