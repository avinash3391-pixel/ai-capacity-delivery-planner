import type { CapacitySummary, PlanningDataset, Risk } from '@planner/domain';
import { findSkillCandidates } from './skills.js';

export function detectRisks(dataset: PlanningDataset, capacity: CapacitySummary, epicId = 'PDS-117632'): Risk[] {
  const risks: Risk[] = [];
  const epic = dataset.workItems.find((item) => item.id === epicId);
  if (!epic) return [{ code: 'DATA_QUALITY', severity: 'HIGH', message: `Epic ${epicId} was not found.` }];

  if (capacity.capacityGapHours < 0) {
    risks.push({
      code: 'CAPACITY_GAP',
      severity: 'HIGH',
      workItemId: epic.id,
      message: `The team has a capacity gap of ${Math.abs(capacity.capacityGapHours)} hours for ${epic.id}.`
    });
  }

  for (const requiredSkill of epic.requiredSkills) {
    const candidates = findSkillCandidates(dataset, requiredSkill);
    if (candidates.length === 0) {
      risks.push({
        code: 'SKILL_GAP',
        severity: 'HIGH',
        workItemId: epic.id,
        message: `No team member has the required skill: ${requiredSkill}.`
      });
    } else if (candidates.length === 1) {
      risks.push({
        code: 'SINGLE_POINT_OF_FAILURE',
        severity: 'MEDIUM',
        workItemId: epic.id,
        message: `${requiredSkill} depends on a single known skilled resource (${candidates[0].employeeName}).`
      });
    }
  }

  for (const depId of epic.dependencyIds) {
    const dependency = dataset.dependencies.find((d) => d.id === depId);
    if (!dependency) {
      risks.push({
        code: 'DATA_QUALITY',
        severity: 'MEDIUM',
        dependencyId: depId,
        message: `Dependency ${depId} is referenced but missing.`
      });
      continue;
    }
    if (dependency.status === 'LATE' || dependency.forecastDate > dependency.requiredDate) {
      risks.push({
        code: 'DEPENDENCY_LATE',
        severity: 'HIGH',
        dependencyId: dependency.id,
        message: `${dependency.name} is required by ${dependency.requiredDate} but is forecast for ${dependency.forecastDate}.`
      });
    }
  }

  return risks;
}
