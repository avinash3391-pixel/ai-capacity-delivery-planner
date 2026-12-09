import type {
  Employee,
  PlanningDataset,
  Priority,
  SkillCandidate,
  SkillLevel,
  SkillProfile,
  SkillSource
} from '@planner/domain';
import { calculateTeamCapacity, DEFAULT_EPIC_ID, isOpenWork } from './capacity.js';
import { daysBetween, formatHours, formatShortDate, isIsoDate } from './dates.js';

export const skillLevelRank: Record<SkillLevel, number> = { BEGINNER: 1, INTERMEDIATE: 2, ADVANCED: 3, EXPERT: 4 };
export const priorityRank: Record<Priority, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };
export const MINIMUM_DELIVERY_LEVEL: SkillLevel = 'INTERMEDIATE';

const skillAliases: Record<string, string> = {
  rn: 'React Native',
  'react-native': 'React Native',
  reactnative: 'React Native',
  k8s: 'Kubernetes',
  kube: 'Kubernetes',
  ts: 'TypeScript',
  js: 'JavaScript',
  cicd: 'CI/CD',
  'ci cd': 'CI/CD',
  'ci-cd': 'CI/CD',
  springboot: 'Spring Boot',
  'spring-boot': 'Spring Boot',
  'test automation': 'QA Automation',
  'api tests': 'API Testing',
  postgres: 'PostgreSQL'
};

export function canonicalSkill(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  return skillAliases[trimmed.toLowerCase()] ?? trimmed;
}

export function sameSkill(left: string, right: string): boolean {
  return canonicalSkill(left).toLowerCase() === canonicalSkill(right).toLowerCase();
}

export function skillsKey(skills: string[]): string {
  const canonical = [...new Set(skills.map(canonicalSkill))].sort((a, b) => a.localeCompare(b));
  return canonical.length ? canonical.join(' + ') : 'No specific skill';
}

export function findSkill(employee: Employee, name: string): SkillProfile | undefined {
  return employee.skills.find((skill) => sameSkill(skill.name, name));
}

export function qualifiesFor(
  employee: Employee,
  requiredSkills: string[],
  minimumLevel: SkillLevel = MINIMUM_DELIVERY_LEVEL
): boolean {
  return requiredSkills.every((required) => {
    const skill = findSkill(employee, required);
    return skill !== undefined && skillLevelRank[skill.level] >= skillLevelRank[minimumLevel];
  });
}

const sourceConfidence: Record<SkillSource, SkillCandidate['confidence']> = {
  WORKDAY: 'HIGH',
  MANAGER_VALIDATED: 'HIGH',
  PROJECT_HISTORY: 'MEDIUM',
  JIRA_HISTORY: 'MEDIUM',
  SELF_DECLARED: 'LOW',
  SIMULATED: 'LOW'
};

const sourceLabel: Record<SkillSource, string> = {
  WORKDAY: 'Workday profile',
  MANAGER_VALIDATED: 'manager validated',
  PROJECT_HISTORY: 'project history',
  JIRA_HISTORY: 'Jira history',
  SELF_DECLARED: 'self-declared',
  SIMULATED: 'simulated, not validated'
};

/** Evidence older than three years is downgraded one level because skills decay without use. */
export function skillConfidence(skill: SkillProfile, asOfDate?: string): SkillCandidate['confidence'] {
  const base = sourceConfidence[skill.source];
  const lastEvidence = skill.lastUsedDate ?? skill.validatedDate;
  if (!asOfDate || !isIsoDate(lastEvidence) || daysBetween(lastEvidence, asOfDate) <= 3 * 365) return base;
  return base === 'HIGH' ? 'MEDIUM' : 'LOW';
}

const confidenceRank = { HIGH: 3, MEDIUM: 2, LOW: 1 } as const;

export function knownSkillNames(dataset: PlanningDataset): string[] {
  const names = new Set<string>();
  for (const employee of dataset.employees) for (const skill of employee.skills) names.add(canonicalSkill(skill.name));
  for (const item of dataset.workItems) for (const skill of item.requiredSkills) names.add(canonicalSkill(skill));
  return [...names].sort((a, b) => b.length - a.length);
}

/** Resolves a free-text skill mention, including known aliases, to a catalogued skill name. */
export function resolveSkillMention(dataset: PlanningDataset, text: string): string | undefined {
  const normalized = ` ${text.toLowerCase().replace(/[^a-z0-9/+#.\s-]/g, ' ')} `;
  const catalogue = knownSkillNames(dataset);
  const direct = catalogue.find((skill) => normalized.includes(` ${skill.toLowerCase()} `));
  if (direct) return direct;
  for (const [alias, skill] of Object.entries(skillAliases)) {
    if (normalized.includes(` ${alias} `) && catalogue.some((known) => sameSkill(known, skill))) return skill;
  }
  return catalogue.find((skill) => normalized.includes(skill.toLowerCase()));
}

export interface SkillSearchOptions {
  epicId?: string;
}

export function findSkillCandidates(
  dataset: PlanningDataset,
  skillName: string,
  options: SkillSearchOptions = {}
): SkillCandidate[] {
  const team = calculateTeamCapacity(dataset, options.epicId ?? DEFAULT_EPIC_ID);
  const windowLabel = `${formatShortDate(team.window.startDate)}-${formatShortDate(team.window.endDate)}`;

  return dataset.employees
    .flatMap((employee): SkillCandidate[] => {
      const skill = findSkill(employee, skillName);
      if (!skill) return [];
      const person = team.people.find((entry) => entry.employeeId === employee.id);
      const availableHours = person
        ? Math.max(0, person.netCapacityHours - person.otherAssignedHours - person.epicAssignedHours)
        : 0;
      const currentWork = dataset.workItems
        .filter((item) => item.assignedEmployeeId === employee.id && isOpenWork(item))
        .sort((a, b) => priorityRank[b.priority] - priorityRank[a.priority])[0];
      const confidence = skillConfidence(skill, dataset.asOfDate);
      const qualifies = skillLevelRank[skill.level] >= skillLevelRank[MINIMUM_DELIVERY_LEVEL];
      const reasons = [
        `${skill.level.toLowerCase()} ${canonicalSkill(skill.name)} (${sourceLabel[skill.source]}, ${confidence.toLowerCase()} confidence)`,
        `${formatHours(availableHours)} unallocated in ${windowLabel}`
      ];
      if (!qualifies) reasons.push('below the intermediate level counted for delivery; suitable for pairing');
      if (currentWork) reasons.push(`currently assigned to ${currentWork.id} (${currentWork.priority} priority)`);
      return [
        {
          employeeId: employee.id,
          employeeName: employee.name,
          skill: canonicalSkill(skill.name),
          level: skill.level,
          yearsExperience: skill.yearsExperience,
          source: skill.source,
          confidence,
          qualifies,
          availableHours,
          currentPriority: currentWork?.priority,
          currentWorkItemId: currentWork?.id,
          reasons
        }
      ];
    })
    .sort(
      (a, b) =>
        Number(b.qualifies) - Number(a.qualifies) ||
        skillLevelRank[b.level] - skillLevelRank[a.level] ||
        confidenceRank[b.confidence] - confidenceRank[a.confidence] ||
        b.availableHours - a.availableHours ||
        priorityRank[a.currentPriority ?? 'LOW'] - priorityRank[b.currentPriority ?? 'LOW'] ||
        a.employeeName.localeCompare(b.employeeName)
    );
}

/** Adds JIRA_HISTORY evidence from completed work; unrecorded skills are added at beginner level (not counted for delivery). */
export function withHistorySkillEvidence(dataset: PlanningDataset): PlanningDataset {
  const next = structuredClone(dataset);
  for (const record of next.history ?? []) {
    const employee = next.employees.find((entry) => entry.id === record.assignedEmployeeId);
    if (!employee) continue;
    for (const skillName of record.requiredSkills) {
      const existing = findSkill(employee, skillName);
      if (existing) {
        existing.evidence = [...new Set([...(existing.evidence ?? []), record.id])];
        if (!existing.lastUsedDate || record.completedDate > existing.lastUsedDate)
          existing.lastUsedDate = record.completedDate;
      } else {
        employee.skills.push({
          name: canonicalSkill(skillName),
          level: 'BEGINNER',
          yearsExperience: 0,
          source: 'JIRA_HISTORY',
          lastUsedDate: record.completedDate,
          evidence: [record.id]
        });
      }
    }
  }
  return next;
}
