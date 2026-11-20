import type { PlanningDataset, SkillFeasibility, TeamCapacity, WorkAllocation } from '@planner/domain';
import { epicDemandItems } from './capacity.js';
import { roundHours } from './dates.js';
import { MINIMUM_DELIVERY_LEVEL, qualifiesFor, skillsKey } from './skills.js';

const UNITS_PER_HOUR = 10;
const toUnits = (hours: number) => Math.max(0, Math.round(hours * UNITS_PER_HOUR));
const toHours = (units: number) => roundHours(units / UNITS_PER_HOUR);

interface FlowEdge {
  to: number;
  reverse: number;
  capacity: number;
  cost: number;
}

/** Successive-shortest-path min-cost max-flow; deterministic for a fixed edge insertion order. */
class MinCostMaxFlow {
  private readonly graph: FlowEdge[][];

  constructor(size: number) {
    this.graph = Array.from({ length: size }, () => []);
  }

  addEdge(from: number, to: number, capacity: number, cost: number): [number, number] {
    this.graph[from].push({ to, reverse: this.graph[to].length, capacity, cost });
    this.graph[to].push({ to: from, reverse: this.graph[from].length - 1, capacity: 0, cost: -cost });
    return [from, this.graph[from].length - 1];
  }

  flowOn([from, index]: [number, number]): number {
    const edge = this.graph[from][index];
    return this.graph[edge.to][edge.reverse].capacity;
  }

  run(source: number, sink: number): number {
    let total = 0;
    const size = this.graph.length;
    for (;;) {
      const distance = new Array<number>(size).fill(Number.POSITIVE_INFINITY);
      const inQueue = new Array<boolean>(size).fill(false);
      const previous = new Array<[number, number] | undefined>(size).fill(undefined);
      distance[source] = 0;
      const queue = [source];
      inQueue[source] = true;
      while (queue.length) {
        const node = queue.shift() as number;
        inQueue[node] = false;
        this.graph[node].forEach((edge, index) => {
          if (edge.capacity > 0 && distance[node] + edge.cost < distance[edge.to]) {
            distance[edge.to] = distance[node] + edge.cost;
            previous[edge.to] = [node, index];
            if (!inQueue[edge.to]) {
              queue.push(edge.to);
              inQueue[edge.to] = true;
            }
          }
        });
      }
      if (distance[sink] === Number.POSITIVE_INFINITY) return total;

      let push = Number.POSITIVE_INFINITY;
      for (let node = sink; node !== source;) {
        const step = previous[node];
        if (!step) return total;
        push = Math.min(push, this.graph[step[0]][step[1]].capacity);
        node = step[0];
      }
      for (let node = sink; node !== source;) {
        const step = previous[node];
        if (!step) return total;
        const edge = this.graph[step[0]][step[1]];
        edge.capacity -= push;
        this.graph[edge.to][edge.reverse].capacity += push;
        node = step[0];
      }
      total += push;
    }
  }
}

/**
 * Allocates epic demand to people who hold every required skill at intermediate level or above.
 * Assignees always keep their own work; moving assigned work costs more than staffing unassigned work.
 */
export function assessSkillFeasibility(dataset: PlanningDataset, team: TeamCapacity): SkillFeasibility {
  const items = epicDemandItems(dataset, team.epicId);
  const employees = dataset.employees;
  const supply = new Map(team.people.map((person) => [person.employeeId, person.availableForEpicHours]));
  const source = 0;
  const sink = 1 + items.length + employees.length;
  const network = new MinCostMaxFlow(sink + 1);
  const itemNode = (index: number) => 1 + index;
  const personNode = (index: number) => 1 + items.length + index;
  const edges: { itemIndex: number; employeeIndex: number; ref: [number, number]; isAssignee: boolean }[] = [];
  const qualified = new Map<string, string[]>();

  items.forEach((item, itemIndex) => {
    const units = toUnits(item.remainingHours);
    network.addEdge(source, itemNode(itemIndex), units, 0);
    const eligible: string[] = [];
    employees.forEach((employee, employeeIndex) => {
      const isAssignee = item.assignedEmployeeId === employee.id;
      if (!isAssignee && !qualifiesFor(employee, item.requiredSkills)) return;
      if (!isAssignee || qualifiesFor(employee, item.requiredSkills)) eligible.push(employee.id);
      const cost = isAssignee ? 0 : item.assignedEmployeeId ? 2 : 1;
      edges.push({
        itemIndex,
        employeeIndex,
        isAssignee,
        ref: network.addEdge(itemNode(itemIndex), personNode(employeeIndex), units, cost)
      });
    });
    qualified.set(item.id, eligible);
  });
  employees.forEach((employee, employeeIndex) => {
    network.addEdge(personNode(employeeIndex), sink, toUnits(supply.get(employee.id) ?? 0), 0);
  });
  network.run(source, sink);

  const allocatedByPerson = new Map<string, number>();
  const allocations: WorkAllocation[] = items.map((item, itemIndex) => {
    const itemEdges = edges.filter((edge) => edge.itemIndex === itemIndex);
    const parts = itemEdges
      .map((edge) => ({ edge, units: network.flowOn(edge.ref) }))
      .filter(({ units }) => units > 0)
      .map(({ edge, units }) => {
        const employee = employees[edge.employeeIndex];
        allocatedByPerson.set(employee.id, (allocatedByPerson.get(employee.id) ?? 0) + units);
        return {
          employeeId: employee.id,
          employeeName: employee.name,
          hours: toHours(units),
          isAssignee: edge.isAssignee
        };
      });
    const allocatedUnits = parts.reduce((sum, part) => sum + toUnits(part.hours), 0);
    return {
      workItemId: item.id,
      demandHours: roundHours(item.remainingHours),
      allocations: parts,
      unallocatedHours: toHours(Math.max(0, toUnits(item.remainingHours) - allocatedUnits)),
      qualifiedEmployeeIds: qualified.get(item.id) ?? []
    };
  });

  const groupKeys = [...new Set(items.map((item) => skillsKey(item.requiredSkills)))];
  const groups = groupKeys.map((key) => {
    const groupItems = items.filter((item) => skillsKey(item.requiredSkills) === key);
    const groupAllocations = allocations.filter((allocation) =>
      groupItems.some((item) => item.id === allocation.workItemId)
    );
    const peopleIds = [...new Set(groupAllocations.flatMap((allocation) => allocation.qualifiedEmployeeIds))];
    const demandHours = roundHours(groupItems.reduce((sum, item) => sum + item.remainingHours, 0));
    const shortfallHours = roundHours(
      groupAllocations.reduce((sum, allocation) => sum + allocation.unallocatedHours, 0)
    );
    return {
      key,
      skills: key === 'No specific skill' ? [] : key.split(' + '),
      demandHours,
      allocatedHours: roundHours(demandHours - shortfallHours),
      shortfallHours,
      workItemIds: groupItems.map((item) => item.id),
      qualifiedPeople: peopleIds.map((employeeId) => {
        const employee = employees.find((entry) => entry.id === employeeId);
        const allocatedHours = roundHours(
          groupAllocations.reduce(
            (sum, allocation) =>
              sum +
              allocation.allocations
                .filter((part) => part.employeeId === employeeId)
                .reduce((total, part) => total + part.hours, 0),
            0
          )
        );
        return {
          employeeId,
          employeeName: employee?.name ?? employeeId,
          supplyHours: supply.get(employeeId) ?? 0,
          allocatedHours
        };
      })
    };
  });

  const demandHours = roundHours(items.reduce((sum, item) => sum + item.remainingHours, 0));
  const shortfallHours = roundHours(allocations.reduce((sum, allocation) => sum + allocation.unallocatedHours, 0));
  return {
    minimumProficiency: MINIMUM_DELIVERY_LEVEL,
    demandHours,
    allocatedHours: roundHours(demandHours - shortfallHours),
    shortfallHours,
    groups: groups.sort((a, b) => b.shortfallHours - a.shortfallHours || a.key.localeCompare(b.key)),
    items: allocations,
    unusedCapacity: employees
      .map((employee) => ({
        employeeId: employee.id,
        employeeName: employee.name,
        hours: toHours(Math.max(0, toUnits(supply.get(employee.id) ?? 0) - (allocatedByPerson.get(employee.id) ?? 0))),
        skills: employee.skills.map((skill) => skill.name)
      }))
      .filter((entry) => entry.hours > 0)
  };
}
