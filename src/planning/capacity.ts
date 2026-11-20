import type { CapacitySummary, PlanningDataset } from '../domain/types.js';

export function calculateCapacity(dataset: PlanningDataset, epicId = 'PDS-117632'): CapacitySummary {
  const totalCapacityHours = dataset.employees.reduce((sum, e) => sum + e.capacityHours, 0);
  const unavailableHours = dataset.employees.reduce((sum, e) => sum + e.unavailableHours, 0);
  const committedHours = dataset.employees.reduce((sum, e) => sum + e.committedHours, 0);
  const availableHours = Math.max(0, totalCapacityHours - unavailableHours - committedHours);
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const requiredHours = epic?.remainingHours ?? 0;

  return {
    totalCapacityHours,
    unavailableHours,
    committedHours,
    availableHours,
    requiredHours,
    capacityGapHours: availableHours - requiredHours
  };
}
