import type {
  DeliveryPlan,
  PlanningDataset,
  Recommendation,
  RecommendationEffect,
  RecoveryPlan,
  ScenarioOperation
} from '@planner/domain';
import { calendarFor, workingDaysBetween } from './calendar.js';
import { isOpenWork } from './capacity.js';
import { addDays, daysBetween, formatHours, formatShortDate, isIsoDate } from './dates.js';
import { applyScenario } from './scenarios.js';
import { findSkill, priorityRank, qualifiesFor } from './skills.js';

export interface PlanOutcome {
  shortfallHours: number;
  highRisks: number;
  completionDate?: string;
  meetsTarget: boolean;
}

export type OutcomeEvaluator = (dataset: PlanningDataset, targetOverride?: string) => PlanOutcome;

interface Candidate {
  id: string;
  type: Recommendation['type'];
  title: string;
  rationale: string;
  tradeOff: string;
  operations: ScenarioOperation[];
  evidence: string[];
}

const typeOrder: Record<Recommendation['type'], number> = {
  DEPENDENCY_ACTION: 1,
  RESOURCE_SWAP: 2,
  SCOPE_CHANGE: 3,
  ADD_CAPACITY: 4,
  DATE_CHANGE: 5,
  SKILL_DEVELOPMENT: 6
};
const MAX_RECOMMENDATIONS = 6;
const MAX_RECOVERY_ACTIONS = 3;

function touchedKeys(operations: ScenarioOperation[]): string[] {
  return operations.flatMap((operation) => {
    switch (operation.kind) {
      case 'DEFER_WORK':
      case 'SET_TARGET':
      case 'CHANGE_ESTIMATE':
        return [`item:${operation.workItemId}`];
      case 'REASSIGN_WORK':
        return [`item:${operation.workItemId}`];
      case 'SHIFT_DEPENDENCY':
        return [`dependency:${operation.dependencyId}`];
      default:
        return [];
    }
  });
}

function candidateTargetDate(operations: ScenarioOperation[], fallback?: string): string | undefined {
  const setTarget = operations.find((operation) => operation.kind === 'SET_TARGET');
  return setTarget?.kind === 'SET_TARGET' ? setTarget.date : fallback;
}

function buildCandidates(dataset: PlanningDataset, plan: DeliveryPlan, baseline: PlanOutcome): Candidate[] {
  const candidates: Candidate[] = [];
  const calendar = calendarFor(dataset);
  const seen = new Set<string>();
  const push = (candidate: Candidate) => {
    if (seen.has(candidate.id)) return;
    seen.add(candidate.id);
    candidates.push(candidate);
  };

  for (const group of plan.feasibility.groups.filter((entry) => entry.shortfallHours > 0)) {
    const groupItems = dataset.workItems.filter((item) => group.workItemIds.includes(item.id));
    const topPriority = Math.max(...groupItems.map((item) => priorityRank[item.priority]));

    for (const person of group.qualifiedPeople) {
      const otherWork = dataset.workItems.filter(
        (item) =>
          item.assignedEmployeeId === person.employeeId &&
          isOpenWork(item) &&
          item.parentWorkItemId !== plan.epicId &&
          priorityRank[item.priority] < topPriority
      );
      for (const item of otherWork) {
        push({
          id: `defer-${item.id}`,
          type: 'RESOURCE_SWAP',
          title: `Defer ${item.id} to free ${person.employeeName} for ${group.key} work`,
          rationale: `${person.employeeName} is qualified for ${group.key}, but ${item.id} (${item.priority}, ${formatHours(
            item.remainingHours
          )}) uses their hours in this window.`,
          tradeOff: `${item.id} (${item.title}) moves to the next release${
            isIsoDate(item.targetDate) ? `; its ${formatShortDate(item.targetDate)} target will be missed` : ''
          }.`,
          operations: [{ kind: 'DEFER_WORK', workItemId: item.id, release: 'next release' }],
          evidence: [item.id, person.employeeId]
        });
      }
    }

    for (const item of groupItems
      .filter((entry) => priorityRank[entry.priority] <= priorityRank.MEDIUM)
      .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority])) {
      push({
        id: `descope-${item.id}`,
        type: 'SCOPE_CHANGE',
        title: `Move ${item.id} (${item.priority}) out of this release`,
        rationale: `${item.title} needs ${formatHours(item.remainingHours)} of ${group.key} capacity, which is short.`,
        tradeOff: `${item.title} is delivered later; confirm the release can ship without it.`,
        operations: [{ kind: 'DEFER_WORK', workItemId: item.id, release: 'next release' }],
        evidence: [item.id]
      });
    }

    const days = Math.max(1, Math.ceil(group.shortfallHours / calendar.hoursPerWorkday));
    const startDate = plan.window.startDate;
    const workingDays = workingDaysBetween(startDate, addDays(startDate, 120), calendar);
    const endDate = workingDays[Math.min(days, workingDays.length) - 1] ?? startDate;
    push({
      id: `temporary-${group.key}`,
      type: 'ADD_CAPACITY',
      title: `Add temporary ${group.key} capacity for ${days} working day(s)`,
      rationale: `Only ${group.qualifiedPeople.map((person) => person.employeeName).join(', ')} can do ${group.key} work.`,
      tradeOff: 'Requires budget and onboarding; assumes intermediate-level productivity from day one.',
      operations: [
        {
          kind: 'ADD_TEMPORARY_CAPACITY',
          name: `Temporary ${group.key} engineer`,
          skills: group.skills.map((name) => ({ name, level: 'INTERMEDIATE' as const })),
          hoursPerDay: calendar.hoursPerWorkday,
          startDate,
          endDate
        }
      ],
      evidence: group.workItemIds
    });
  }

  for (const risk of plan.risks.filter((entry) => entry.code === 'DEPENDENCY_LATE' && entry.dependencyId)) {
    const dependency = dataset.dependencies.find((entry) => entry.id === risk.dependencyId);
    if (!dependency || !isIsoDate(dependency.forecastDate) || !isIsoDate(dependency.requiredDate)) continue;
    const days = daysBetween(dependency.forecastDate, dependency.requiredDate);
    if (days >= 0) continue;
    push({
      id: `escalate-${dependency.id}`,
      type: 'DEPENDENCY_ACTION',
      title: `Escalate ${dependency.name} to arrive by ${formatShortDate(dependency.requiredDate)}`,
      rationale: `${dependency.ownerTeam} forecasts ${formatShortDate(dependency.forecastDate)}, ${-days} calendar day(s) after it is needed.`,
      tradeOff: `Needs a commitment from ${dependency.ownerTeam}; the planner cannot change their forecast.`,
      operations: [{ kind: 'SHIFT_DEPENDENCY', dependencyId: dependency.id, days }],
      evidence: [dependency.id, ...(risk.workItemIds ?? [])]
    });
  }

  const unused = new Map(plan.feasibility.unusedCapacity.map((entry) => [entry.employeeId, entry.hours]));
  for (const person of plan.teamCapacity.people.filter((entry) => entry.overallocatedHours > 0)) {
    const item = dataset.workItems
      .filter(
        (entry) =>
          entry.assignedEmployeeId === person.employeeId && entry.parentWorkItemId === plan.epicId && isOpenWork(entry)
      )
      .sort((a, b) => a.remainingHours - b.remainingHours)[0];
    if (!item) continue;
    const receiver = dataset.employees.find(
      (employee) =>
        employee.id !== person.employeeId &&
        qualifiesFor(employee, item.requiredSkills) &&
        (unused.get(employee.id) ?? 0) >= item.remainingHours
    );
    if (!receiver) continue;
    push({
      id: `reassign-${item.id}`,
      type: 'RESOURCE_SWAP',
      title: `Reassign ${item.id} from ${person.employeeName} to ${receiver.name}`,
      rationale: `${person.employeeName} is ${formatHours(person.overallocatedHours)} over capacity; ${receiver.name} is qualified and has spare hours.`,
      tradeOff: `${receiver.name} needs a handover; context-switching cost is not modelled.`,
      operations: [{ kind: 'REASSIGN_WORK', workItemId: item.id, employeeId: receiver.id }],
      evidence: [item.id, person.employeeId, receiver.id]
    });
  }

  if (baseline.completionDate && plan.targetDate !== 'unknown' && baseline.completionDate > plan.targetDate) {
    push({
      id: 'move-target',
      type: 'DATE_CHANGE',
      title: `Move the ${plan.epicId} target to ${formatShortDate(baseline.completionDate)}`,
      rationale: `With current staffing and forecasts, ${formatShortDate(baseline.completionDate)} is the earliest calculable completion.`,
      tradeOff: 'Stakeholders accept a later date; scope and staffing stay unchanged.',
      operations: [{ kind: 'SET_TARGET', workItemId: plan.epicId, date: baseline.completionDate }],
      evidence: plan.schedule?.criticalPath ?? []
    });
  }

  return candidates;
}

function pairingSuggestions(dataset: PlanningDataset, plan: DeliveryPlan): Recommendation[] {
  const suggestions: Recommendation[] = [];
  const singleSkillRisks = plan.risks.filter(
    (risk) => risk.code === 'SINGLE_POINT_OF_FAILURE' && risk.employeeIds?.length
  );
  for (const risk of singleSkillRisks) {
    const skill = risk.message.split(' depends on ')[0];
    const expert = dataset.employees.find((employee) => employee.id === risk.employeeIds?.[0]);
    const learner = dataset.employees.find((employee) => {
      const profile = findSkill(employee, skill);
      return employee.id !== expert?.id && profile?.level === 'BEGINNER';
    });
    if (!expert || !learner) continue;
    suggestions.push({
      id: `pair-${learner.id}-${skill}`,
      type: 'SKILL_DEVELOPMENT',
      title: `Pair ${learner.name} with ${expert.name} to build ${skill} backup`,
      rationale: `${learner.name} has beginner-level ${skill}; ${expert.name} is the only qualified person.`,
      impact: 'Reduces key-person risk over time; it does not add delivery capacity in this window.',
      tradeOff: `${expert.name} spends some time mentoring.`,
      operations: [],
      evidence: [learner.id, expert.id]
    });
  }
  return suggestions;
}

function effectBetween(before: PlanOutcome, after: PlanOutcome): RecommendationEffect {
  return {
    shortfallBeforeHours: before.shortfallHours,
    shortfallAfterHours: after.shortfallHours,
    highRisksBefore: before.highRisks,
    highRisksAfter: after.highRisks,
    completionBefore: before.completionDate,
    completionAfter: after.completionDate
  };
}

function completionGainDays(effect: RecommendationEffect): number {
  if (!effect.completionAfter) return -1;
  if (!effect.completionBefore) return 365;
  return daysBetween(effect.completionAfter, effect.completionBefore);
}

function improves(effect: RecommendationEffect): boolean {
  return (
    effect.shortfallAfterHours < effect.shortfallBeforeHours ||
    effect.highRisksAfter < effect.highRisksBefore ||
    completionGainDays(effect) > 0
  );
}

export function describeEffect(effect: RecommendationEffect): string {
  const parts: string[] = [];
  if (effect.shortfallAfterHours !== effect.shortfallBeforeHours) {
    parts.push(
      `skill shortfall ${formatHours(effect.shortfallBeforeHours)} -> ${formatHours(effect.shortfallAfterHours)}`
    );
  }
  if (effect.completionBefore !== effect.completionAfter) {
    parts.push(
      `earliest completion ${effect.completionBefore ? formatShortDate(effect.completionBefore) : 'not calculable'} -> ${
        effect.completionAfter ? formatShortDate(effect.completionAfter) : 'not calculable'
      }`
    );
  }
  if (effect.highRisksAfter !== effect.highRisksBefore) {
    parts.push(`high-severity risks ${effect.highRisksBefore} -> ${effect.highRisksAfter}`);
  }
  return parts.length ? `${parts.join('; ')}.` : 'No measurable change in this window.';
}

export function generateRecommendations(
  dataset: PlanningDataset,
  plan: DeliveryPlan,
  baseline: PlanOutcome,
  evaluate: OutcomeEvaluator
): { recommendations: Recommendation[]; recoveryPlan?: RecoveryPlan } {
  const target = plan.targetDate === 'unknown' ? undefined : plan.targetDate;
  const evaluated = buildCandidates(dataset, plan, baseline)
    .map((candidate) => {
      const outcome = evaluate(
        applyScenario(dataset, candidate.operations),
        candidateTargetDate(candidate.operations, target)
      );
      const effect = effectBetween(baseline, outcome);
      return { candidate, outcome, effect };
    })
    .filter(({ candidate, effect, outcome }) =>
      candidate.type === 'DATE_CHANGE' ? outcome.meetsTarget : improves(effect)
    )
    .sort(
      (a, b) =>
        Number(a.candidate.type === 'DATE_CHANGE') - Number(b.candidate.type === 'DATE_CHANGE') ||
        Number(b.outcome.meetsTarget) - Number(a.outcome.meetsTarget) ||
        completionGainDays(b.effect) - completionGainDays(a.effect) ||
        b.effect.shortfallBeforeHours -
          b.effect.shortfallAfterHours -
          (a.effect.shortfallBeforeHours - a.effect.shortfallAfterHours) ||
        b.effect.highRisksBefore - b.effect.highRisksAfter - (a.effect.highRisksBefore - a.effect.highRisksAfter) ||
        typeOrder[a.candidate.type] - typeOrder[b.candidate.type] ||
        a.candidate.id.localeCompare(b.candidate.id)
    );

  const recommendations: Recommendation[] = evaluated.slice(0, MAX_RECOMMENDATIONS).map(({ candidate, effect }) => ({
    ...candidate,
    impact: describeEffect(effect),
    effect
  }));

  let recoveryPlan: RecoveryPlan | undefined;
  if (!baseline.meetsTarget) {
    const chosen: typeof evaluated = [];
    let current = baseline;
    let operations: ScenarioOperation[] = [];
    for (const entry of evaluated.filter((item) => item.candidate.type !== 'DATE_CHANGE')) {
      if (chosen.length >= MAX_RECOVERY_ACTIONS || current.meetsTarget) break;
      const keys = touchedKeys(entry.candidate.operations);
      if (keys.some((key) => touchedKeys(operations).includes(key))) continue;
      const combined = [...operations, ...entry.candidate.operations];
      const outcome = evaluate(applyScenario(dataset, combined), target);
      if (!improves(effectBetween(current, outcome)) && !(outcome.meetsTarget && !current.meetsTarget)) continue;
      chosen.push(entry);
      operations = combined;
      current = outcome;
    }
    if (chosen.length) {
      recoveryPlan = {
        recommendationIds: chosen.map((entry) => entry.candidate.id),
        operations,
        effect: effectBetween(baseline, current),
        resolvesShortfall: current.shortfallHours === 0,
        meetsTarget: current.meetsTarget
      };
    }
  }

  return { recommendations: [...recommendations, ...pairingSuggestions(dataset, plan)], recoveryPlan };
}
