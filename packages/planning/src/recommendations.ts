import type { PlanningDataset, Priority, Recommendation, Risk } from '@planner/domain';
import { findSkillCandidates } from './skills.js';

const priorityRank = (priority: Priority): number =>
  ({
    CRITICAL: 4,
    HIGH: 3,
    MEDIUM: 2,
    LOW: 1
  })[priority];

export function generateRecommendations(dataset: PlanningDataset, risks: Risk[]): Recommendation[] {
  const recommendations: Recommendation[] = [];

  const capacityOrSkillRisk = risks.some(
    (risk) => risk.code === 'CAPACITY_GAP' || risk.code === 'SINGLE_POINT_OF_FAILURE'
  );
  const activeWork = dataset.workItems.filter((item) => item.status !== 'DONE' && item.type !== 'EPIC');
  const criticalWork = activeWork
    .filter((item) => item.priority === 'CRITICAL' || item.priority === 'HIGH')
    .sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority));

  if (capacityOrSkillRisk) {
    for (const targetWork of criticalWork) {
      const swap = targetWork.requiredSkills
        .flatMap((skill) => findSkillCandidates(dataset, skill))
        .map((candidate) => ({
          candidate,
          currentWork: activeWork.find(
            (item) => item.assignedEmployeeId === candidate.employeeId && item.id !== targetWork.id
          )
        }))
        .find(
          ({ currentWork }) => currentWork && priorityRank(currentWork.priority) < priorityRank(targetWork.priority)
        );

      if (!swap?.currentWork) continue;

      recommendations.push({
        id: `rec-resource-swap-${targetWork.id}`,
        type: 'RESOURCE_SWAP',
        title: `Move ${swap.candidate.employeeName} to the critical ${targetWork.requiredSkills[0]} work`,
        rationale: `${swap.candidate.employeeName} has ${swap.candidate.level.toLowerCase()} ${targetWork.requiredSkills[0]} skills and is currently assigned to lower-priority work.`,
        impact: `Protects ${targetWork.id}; defers ${swap.currentWork.remainingHours} h of lower-priority work on ${swap.currentWork.id}. A date impact is not calculated without dated allocations.`,
        scoreDelta: 12
      });
      break;
    }
  }

  const riskWorkItemIds = new Set(risks.flatMap((risk) => (risk.workItemId ? [risk.workItemId] : [])));
  const riskWorkItems = dataset.workItems.filter((item) => riskWorkItemIds.has(item.id));
  for (const skill of new Set(riskWorkItems.flatMap((item) => item.requiredSkills))) {
    const candidates = findSkillCandidates(dataset, skill);
    if (candidates.length !== 1) continue;

    const candidate = candidates[0];
    const relatedWorkItem = activeWork.find(
      (item) =>
        item.requiredSkills.some((requiredSkill) => requiredSkill.toLowerCase() === skill.toLowerCase()) &&
        item.assignedEmployeeId !== candidate.employeeId
    );
    if (!relatedWorkItem) continue;

    const hoursStillNeeded = Math.max(0, relatedWorkItem.remainingHours - candidate.availableHours);
    recommendations.push({
      id: `rec-skill-${skill.toLowerCase().replace(/\s+/g, '-')}`,
      type: 'RESOURCE_SWAP',
      title: `Use ${candidate.employeeName} for ${skill} work`,
      rationale: `${candidate.employeeName} has ${candidate.level.toLowerCase()} ${skill} experience and ${candidate.availableHours} currently available hours.`,
      impact: `Could cover ${Math.min(candidate.availableHours, relatedWorkItem.remainingHours)} of ${relatedWorkItem.remainingHours} h for ${relatedWorkItem.id}; ${hoursStillNeeded} h still need coverage.`,
      scoreDelta: 10
    });
  }

  for (const risk of risks.filter((item) => item.code === 'DEPENDENCY_LATE')) {
    const dependency = dataset.dependencies.find((item) => item.id === risk.dependencyId);
    if (!dependency) continue;

    recommendations.push({
      id: `rec-dependency-${dependency.id}`,
      type: 'DEPENDENCY_ACTION',
      title: `Escalate or pull forward ${dependency.name}`,
      rationale: `${dependency.name} is forecast for ${dependency.forecastDate}, after its required date of ${dependency.requiredDate}.`,
      impact: 'Removes a critical-path blocker for dependent work.',
      scoreDelta: 14
    });
  }

  if (risks.some((risk) => risk.code === 'CAPACITY_GAP')) {
    const deferrableWork = activeWork
      .filter((item) => item.priority === 'LOW' || item.priority === 'MEDIUM')
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority))[0];
    recommendations.push({
      id: 'rec-scope',
      type: 'SCOPE_CHANGE',
      title: 'Move lower-priority scope to the next release',
      rationale: 'Required effort exceeds currently available team capacity.',
      impact: deferrableWork
        ? `Deferring ${deferrableWork.id} would release ${deferrableWork.remainingHours} h while keeping the critical target date unchanged.`
        : 'Reduces required effort while keeping the critical target date unchanged.',
      scoreDelta: 8
    });
  }

  return recommendations;
}
