import type { PlanningDataset, SkillCandidate } from '@planner/domain';

const priorityWeight = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 } as const;
const skillWeight = { EXPERT: 4, ADVANCED: 3, INTERMEDIATE: 2, BEGINNER: 1 } as const;

export function findSkillCandidates(dataset: PlanningDataset, skillName: string): SkillCandidate[] {
  const normalized = skillName.trim().toLowerCase();

  return dataset.employees
    .flatMap((employee) => {
      const skill = employee.skills.find((s) => s.name.toLowerCase() === normalized);
      if (!skill) return [];

      const currentWork = dataset.workItems.find(
        (item) => item.assignedEmployeeId === employee.id && item.status !== 'DONE'
      );
      return [
        {
          employeeId: employee.id,
          employeeName: employee.name,
          skill: skill.name,
          level: skill.level,
          yearsExperience: skill.yearsExperience,
          availableHours: Math.max(0, employee.capacityHours - employee.unavailableHours - employee.committedHours),
          currentPriority: currentWork?.priority,
          currentWorkItemId: currentWork?.id
        }
      ];
    })
    .sort((a, b) => {
      const levelDiff = skillWeight[b.level] - skillWeight[a.level];
      if (levelDiff) return levelDiff;
      const availabilityDiff = b.availableHours - a.availableHours;
      if (availabilityDiff) return availabilityDiff;
      return priorityWeight[a.currentPriority ?? 'LOW'] - priorityWeight[b.currentPriority ?? 'LOW'];
    });
}
