import { scenarioOperationSchema } from '@planner/domain';
import type {
  DeliveryPlan,
  PlanningDataset,
  Risk,
  ScenarioComparison,
  ScenarioOperationInput,
  ScenarioOutcomeSummary
} from '@planner/domain';
import { assessSkillFeasibility } from './allocation.js';
import { calculateTeamCapacity, DEFAULT_EPIC_ID, resolveAssessmentWindow, toCapacitySummary } from './capacity.js';
import { addDays, daysBetween, isIsoDate } from './dates.js';
import { simulateCompletion } from './forecast.js';
import { generateRecommendations, type PlanOutcome } from './recommendations.js';
import { buildRiskContext, detectRisks } from './risks.js';
import { applyScenario, describeOperation } from './scenarios.js';
import { buildSchedule } from './scheduler.js';

export interface DeliveryPlanOptions {
  targetDate?: string;
  includeRecommendations?: boolean;
  /** Adds a seeded Monte Carlo completion range; off by default because it re-runs the schedule. */
  includeForecast?: boolean;
  forecastRuns?: number;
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
    forecast: options.includeForecast
      ? simulateCompletion(dataset, epicId, window.startDate, staffing, { runs: options.forecastRuns })
      : undefined,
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

function summarize(plan: DeliveryPlan): ScenarioOutcomeSummary {
  const outcome = outcomeOf(plan);
  return {
    completionDate: outcome.completionDate,
    shortfallHours: outcome.shortfallHours,
    highRisks: outcome.highRisks,
    meetsTarget: outcome.meetsTarget,
    availableHours: plan.capacity.availableHours,
    demandHours: plan.capacity.requiredHours
  };
}

/** Baseline-versus-scenario comparison; the input dataset is not modified. */
export function compareScenario(
  dataset: PlanningDataset,
  operations: ScenarioOperationInput[],
  epicId = DEFAULT_EPIC_ID,
  targetDate?: string
): ScenarioComparison {
  const scenario = applyScenario(dataset, operations);
  const baseline = summarize(buildDeliveryPlan(dataset, epicId, { targetDate, includeRecommendations: false }));
  const after = summarize(buildDeliveryPlan(scenario, epicId, { targetDate, includeRecommendations: false }));
  return {
    operations: operations.map((operation) => describeOperation(scenarioOperationSchema.parse(operation), dataset)),
    baseline,
    scenario: after,
    completionShiftDays:
      baseline.completionDate && after.completionDate
        ? daysBetween(baseline.completionDate, after.completionDate)
        : undefined
  };
}
