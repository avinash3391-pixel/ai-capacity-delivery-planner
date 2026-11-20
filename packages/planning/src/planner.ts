import type { DeliveryPlan, PlanningDataset } from '@planner/domain';
import { calculateCapacity } from './capacity.js';
import { detectRisks } from './risks.js';
import { generateRecommendations } from './recommendations.js';

export function buildDeliveryPlan(dataset: PlanningDataset, epicId = 'PDS-117632'): DeliveryPlan {
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const capacity = calculateCapacity(dataset, epicId);
  const risks = detectRisks(dataset, capacity, epicId);
  const recommendations = generateRecommendations(dataset, risks);

  const riskPenalty = risks.reduce(
    (sum, risk) => sum + (risk.severity === 'HIGH' ? 15 : risk.severity === 'MEDIUM' ? 8 : 3),
    0
  );
  const capacityPenalty =
    capacity.capacityGapHours < 0 ? Math.min(25, Math.ceil(Math.abs(capacity.capacityGapHours) / 20)) : 0;
  const healthScore = Math.max(0, Math.min(100, 100 - riskPenalty - capacityPenalty));
  const health = healthScore >= 80 ? 'ON_TRACK' : healthScore >= 60 ? 'WATCH' : 'AT_RISK';

  return {
    teamName: dataset.teamName,
    targetDate: epic?.targetDate ?? 'unknown',
    healthScore,
    health,
    capacity,
    risks,
    recommendations
  };
}
