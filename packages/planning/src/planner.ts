import type { DeliveryPlan, PlanningDataset, Risk } from '@planner/domain';
import { assessSkillFeasibility } from './allocation.js';
import { calculateTeamCapacity, DEFAULT_EPIC_ID, resolveAssessmentWindow, toCapacitySummary } from './capacity.js';
import { addDays, isIsoDate } from './dates.js';
import { generateRecommendations, type PlanOutcome } from './recommendations.js';
import { buildRiskContext, detectRisks } from './risks.js';
import { buildSchedule } from './scheduler.js';

export interface DeliveryPlanOptions {
  targetDate?: string;
  includeRecommendations?: boolean;
}

const STAFFING_HORIZON_DAYS = 120;
const severityPenalty = { HIGH: 10, MEDIUM: 3, LOW: 1 } as const;

/** Deterministic risk index (0-100); it is not a probability of delivery. */
export function riskIndex(risks: Risk[], shortfallHours: number): number {
  const riskPenalty = risks.reduce((sum, risk) => sum + severityPenalty[risk.severity], 0);
  const shortfallPenalty = shortfallHours > 0 ? Math.min(25, Math.ceil(shortfallHours / 20)) : 0;
  return Math.max(0, Math.min(100, 100 - riskPenalty - shortfallPenalty));
}

export function buildDeliveryPlan(
  dataset: PlanningDataset,
  epicId = DEFAULT_EPIC_ID,
  options: DeliveryPlanOptions = {}
): DeliveryPlan {
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const configuredTarget = epic && isIsoDate(epic.targetDate) ? epic.targetDate : undefined;
  const targetDate = isIsoDate(options.targetDate) ? options.targetDate : configuredTarget;
  const window = resolveAssessmentWindow(dataset, targetDate);
  const teamCapacity = calculateTeamCapacity(dataset, epicId, window);
  const feasibility = assessSkillFeasibility(dataset, teamCapacity);

  const staffingWindow = resolveAssessmentWindow(dataset, addDays(window.startDate, STAFFING_HORIZON_DAYS));
  const staffing = assessSkillFeasibility(dataset, calculateTeamCapacity(dataset, epicId, staffingWindow));
  const schedule = buildSchedule(dataset, epicId, window.startDate, staffing);

  const risks = detectRisks(buildRiskContext(dataset, epicId, teamCapacity, feasibility, { schedule, targetDate }));
  const healthScore = riskIndex(risks, feasibility.shortfallHours);
  const plan: DeliveryPlan = {
    teamName: dataset.teamName,
    epicId,
    targetDate: targetDate ?? 'unknown',
    window,
    healthScore,
    health: healthScore >= 80 ? 'ON_TRACK' : healthScore >= 60 ? 'WATCH' : 'AT_RISK',
    capacity: toCapacitySummary(teamCapacity),
    teamCapacity,
    feasibility,
    schedule,
    risks,
    recommendations: []
  };

  if (options.includeRecommendations === false) return plan;
  const baseline = outcomeOf(plan);
  const { recommendations, recoveryPlan } = generateRecommendations(dataset, plan, baseline, (scenario, target) =>
    evaluateOutcome(scenario, epicId, target ?? targetDate)
  );
  return { ...plan, recommendations, recoveryPlan };
}

export function outcomeOf(plan: DeliveryPlan): PlanOutcome {
  const completionDate = plan.schedule?.completionDate;
  return {
    shortfallHours: plan.feasibility.shortfallHours,
    highRisks: plan.risks.filter((risk) => risk.severity === 'HIGH').length,
    completionDate,
    meetsTarget:
      plan.feasibility.shortfallHours === 0 &&
      completionDate !== undefined &&
      (plan.targetDate === 'unknown' || completionDate <= plan.targetDate)
  };
}

export function evaluateOutcome(dataset: PlanningDataset, epicId: string, targetDate?: string): PlanOutcome {
  return outcomeOf(buildDeliveryPlan(dataset, epicId, { targetDate, includeRecommendations: false }));
}
