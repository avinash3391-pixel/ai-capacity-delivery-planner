import type {
  AssessmentEvidence,
  AssessmentVerdict,
  DeliveryPlan,
  PlanningDataset,
  SourceEvidence,
  ValidatedAssessment,
  ValidationIssue
} from '@planner/domain';
import { capacityEquation } from './capacity.js';
import { formatHours, formatShortDate, isIsoDate } from './dates.js';
import { validateDatasetReferences } from './dataset-validation.js';

const SOURCE_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface ValidationOptions {
  requestedTargetDate?: string;
  requestKind?: 'TARGET_DATE' | 'DELIVERY_FORECAST';
}

export function validateDeliveryAssessment(
  dataset: PlanningDataset,
  plan: DeliveryPlan,
  epicId: string,
  options: ValidationOptions = {}
): ValidatedAssessment {
  const issues: ValidationIssue[] = [];
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const requestedTargetDate = options.requestedTargetDate;
  const configuredTargetDate = epic?.targetDate;
  const asOfDate = dataset.asOfDate;
  const planningWindow = dataset.planningWindow;
  const requestKind = options.requestKind ?? 'TARGET_DATE';
  const aggregate = planningWindow?.capacityGranularity === 'AGGREGATE';

  if (!epic) {
    issues.push({
      code: 'MISSING_WORK_ITEM',
      severity: 'ERROR',
      message: `Planning epic ${epicId} was not found in the loaded dataset.`
    });
  }

  if (!isIsoDate(asOfDate)) {
    issues.push({
      code: 'MISSING_AS_OF_DATE',
      severity: 'ERROR',
      message: 'An as-of date is required to distinguish current planning evidence from stale records.'
    });
  }

  if (!planningWindow) {
    issues.push({
      code: 'MISSING_PLANNING_WINDOW',
      severity: 'ERROR',
      message: 'A start and end date are required for the capacity figures used in this assessment.',
      requiredInputs: [
        { name: 'planningStartDate', label: 'Development start date', type: 'date', required: true },
        { name: 'planningEndDate', label: 'Development end date', type: 'date', required: true },
        { name: 'hoursPerWorkday', label: 'Hours per workday', type: 'number', required: true },
        { name: 'workdaysPerWeek', label: 'Workdays per week', type: 'number', required: true }
      ]
    });
  } else if (
    !isIsoDate(planningWindow.startDate) ||
    !isIsoDate(planningWindow.endDate) ||
    planningWindow.startDate > planningWindow.endDate
  ) {
    issues.push({
      code: 'INVALID_PLANNING_WINDOW',
      severity: 'ERROR',
      message: 'The configured planning window is not a valid ordered date range.',
      requiredInputs: [
        {
          name: 'planningStartDate',
          label: 'Development start date',
          type: 'date',
          required: true,
          currentValue: planningWindow.startDate
        },
        {
          name: 'planningEndDate',
          label: 'Development end date',
          type: 'date',
          required: true,
          currentValue: planningWindow.endDate
        }
      ]
    });
  }

  const isConfiguredTargetStale = Boolean(
    asOfDate && isIsoDate(configuredTargetDate) && configuredTargetDate < asOfDate
  );
  const isRequestedTargetStale = Boolean(asOfDate && requestedTargetDate && requestedTargetDate < asOfDate);

  if (isConfiguredTargetStale) {
    issues.push({
      code: 'STALE_CONFIGURED_TARGET',
      severity: requestedTargetDate || requestKind === 'DELIVERY_FORECAST' ? 'WARNING' : 'ERROR',
      message: `Configured epic target ${configuredTargetDate} is before the data as-of date ${asOfDate}.`,
      source: epicId
    });
  }

  if (isRequestedTargetStale) {
    issues.push({
      code: 'STALE_REQUESTED_TARGET',
      severity: 'ERROR',
      message: `Requested delivery date ${requestedTargetDate} is before the data as-of date ${asOfDate}.`,
      requiredInputs: [
        {
          name: 'targetDate',
          label: 'Updated delivery target',
          type: 'date',
          required: true,
          subjectId: epicId,
          currentValue: requestedTargetDate
        }
      ]
    });
  }

  const assessedTarget =
    requestKind === 'DELIVERY_FORECAST' ? undefined : (requestedTargetDate ?? configuredTargetDate);
  if (planningWindow && isIsoDate(assessedTarget) && !isRequestedTargetStale) {
    if (assessedTarget > planningWindow.endDate) {
      issues.push({
        code: 'TARGET_OUTSIDE_PLANNING_WINDOW',
        severity: aggregate ? 'ERROR' : 'WARNING',
        message: aggregate
          ? `${assessedTarget} is outside the configured capacity window ${planningWindow.startDate} to ${planningWindow.endDate}.`
          : `${assessedTarget} is after the ${planningWindow.endDate} planning window end; later capacity assumes no further recorded leave or commitments.`
      });
    } else if (aggregate && assessedTarget < planningWindow.endDate) {
      issues.push({
        code: 'DATE_LEVEL_CAPACITY_REQUIRED',
        severity: 'ERROR',
        message: `Capacity is aggregated through ${planningWindow.endDate}; the requested ${assessedTarget} date requires daily or weekly allocation data.`
      });
    }
  }

  if (epic) {
    for (const dependencyId of epic.dependencyIds) {
      if (!dataset.dependencies.some((dependency) => dependency.id === dependencyId)) {
        issues.push({
          code: 'MISSING_DEPENDENCY',
          severity: 'ERROR',
          message: `Dependency ${dependencyId} is referenced by ${epic.id} but is absent from the dataset.`,
          source: dependencyId
        });
      }
    }

    const childItems = dataset.workItems.filter(
      (item) => item.parentWorkItemId === epic.id && item.status !== 'DONE' && !item.deferredTo
    );
    const relevantDependencyIds = new Set([...epic.dependencyIds, ...childItems.flatMap((item) => item.dependencyIds)]);
    for (const dependency of dataset.dependencies) {
      if (!relevantDependencyIds.has(dependency.id) || dependency.status === 'DONE') continue;
      if (!isIsoDate(dependency.forecastDate)) {
        issues.push({
          code: 'MISSING_DEPENDENCY_FORECAST',
          severity: 'ERROR',
          message: `${dependency.name} (${dependency.ownerTeam}) has no forecast date, so work that depends on it cannot be scheduled.`,
          source: dependency.id,
          requiredInputs: [
            {
              name: 'dependencyForecastDate',
              label: `${dependency.name} forecast date`,
              type: 'date',
              required: true,
              subjectId: dependency.id
            }
          ]
        });
      }
    }
    const childRemainingHours = Math.round(childItems.reduce((sum, item) => sum + item.remainingHours, 0) * 10) / 10;
    if (childItems.length > 0 && childRemainingHours !== epic.remainingHours) {
      issues.push({
        code: 'INCONSISTENT_EPIC_EFFORT',
        severity: 'ERROR',
        message: `${epic.id} reports ${epic.remainingHours} h remaining, but its open child work totals ${childRemainingHours} h.`,
        source: epic.id
      });
    }
  }

  for (const message of validateDatasetReferences(dataset)) {
    issues.push({ code: 'INVALID_REFERENCE', severity: 'WARNING', message });
  }

  for (const [source, health] of Object.entries(dataset.sourceHealth ?? {})) {
    if (health.status === 'OK') continue;
    const blocksCapacity = health.status === 'DOWN' && (source === 'workday' || source === 'jira');
    issues.push({
      code: 'SOURCE_UNAVAILABLE',
      severity: blocksCapacity ? 'ERROR' : 'WARNING',
      message: `${source} data is ${health.status === 'DOWN' ? 'unavailable' : 'incomplete'}${health.message ? `: ${health.message}` : ''}.`,
      source
    });
  }

  if (requestKind === 'DELIVERY_FORECAST') {
    if (aggregate) {
      issues.push({
        code: 'UNSUPPORTED_FORECAST',
        severity: 'ERROR',
        message:
          'An earliest delivery date cannot be calculated from aggregate capacity; daily or weekly availability, dependency forecasts, and a working calendar are required.'
      });
    } else if (!plan.schedule?.completionDate) {
      issues.push({
        code: 'UNSUPPORTED_FORECAST',
        severity: 'ERROR',
        message:
          'The schedule cannot reach completion: some epic work has no qualified person or depends on a dependency without a forecast date.'
      });
    }
  }

  const sources = buildSourceEvidence(dataset, asOfDate, issues);
  const summary = plan.capacity;
  const completion = plan.schedule?.completionDate;
  const meetsTarget =
    plan.feasibility.shortfallHours === 0 &&
    completion !== undefined &&
    (plan.targetDate === 'unknown' || completion <= plan.targetDate);

  const evidence: AssessmentEvidence = {
    epicId,
    requestedTargetDate,
    plan,
    dates: {
      asOfDate,
      requestedTargetDate,
      configuredTargetDate,
      planningWindow: planningWindow
        ? { startDate: planningWindow.startDate, endDate: planningWindow.endDate }
        : undefined,
      isConfiguredTargetStale,
      isRequestedTargetStale
    },
    capacity: {
      scope: 'TEAM_PLANNING_WINDOW',
      teamName: dataset.teamName,
      periodStart: plan.window.startDate,
      periodEnd: plan.window.endDate,
      grossHours: summary.totalCapacityHours,
      unavailableHours: summary.unavailableHours,
      committedHours: summary.committedHours,
      availableHours: summary.availableHours,
      requiredHours: summary.requiredHours,
      gapHours: summary.capacityGapHours,
      skillShortfallHours: plan.feasibility.shortfallHours,
      formula: capacityEquation(plan.teamCapacity)
    },
    schedule: {
      earliestCompletionDate: completion,
      criticalPath: plan.schedule?.criticalPath ?? [],
      meetsTarget,
      forecast: plan.forecast
    },
    issues,
    sources,
    assumptions: [...plan.teamCapacity.assumptions, ...(plan.schedule?.assumptions ?? [])],
    limitations: buildLimitations(requestKind, planningWindow, requestedTargetDate)
  };

  const verdict = chooseVerdict(plan, issues, meetsTarget);
  const reason = verdictReason(verdict, plan, issues, meetsTarget);
  return {
    verdict,
    reason:
      requestKind === 'DELIVERY_FORECAST' && verdict !== 'NOT_ENOUGH_DATA' && completion
        ? `Earliest calculable completion: ${formatShortDate(completion)} (${completion}). ${reason}`
        : reason,
    evidence
  };
}

function buildSourceEvidence(
  dataset: PlanningDataset,
  asOfDate: string | undefined,
  issues: ValidationIssue[]
): SourceEvidence[] {
  const labels =
    dataset.dataSource === 'REAL'
      ? (['JIRA', 'WORKDAY', 'AHA'] as const)
      : dataset.dataSource === 'HYBRID'
        ? (['JIRA', 'MOCK'] as const)
        : (['MOCK'] as const);
  return labels
    .filter((source) => source !== 'AHA' || dataset.sourceTimestamps?.aha !== undefined)
    .map((source) => {
      const key = source.toLowerCase() as 'jira' | 'workday' | 'aha' | 'mock';
      const refreshedAt = dataset.sourceTimestamps?.[key];
      const freshness = sourceFreshness(refreshedAt, asOfDate);
      if (freshness === 'STALE') {
        issues.push({
          code: 'STALE_SOURCE_DATA',
          severity: 'WARNING',
          message: `${source} data was refreshed more than 24 hours before the assessment as-of date.`,
          source
        });
      }
      return { source, refreshedAt, freshness };
    });
}

function sourceFreshness(timestamp: string | undefined, asOfDate: string | undefined): SourceEvidence['freshness'] {
  if (!timestamp || !asOfDate || !Number.isFinite(Date.parse(timestamp)) || !isIsoDate(asOfDate)) return 'UNKNOWN';
  const asOfTime = Date.parse(`${asOfDate}T23:59:59Z`);
  return asOfTime - Date.parse(timestamp) <= SOURCE_STALE_AFTER_MS ? 'CURRENT' : 'STALE';
}

function chooseVerdict(plan: DeliveryPlan, issues: ValidationIssue[], meetsTarget: boolean): AssessmentVerdict {
  if (issues.some((issue) => issue.severity === 'ERROR')) return 'NOT_ENOUGH_DATA';
  if (plan.risks.some((risk) => risk.code === 'SKILL_GAP')) return 'NOT_FEASIBLE';
  if (meetsTarget) return plan.risks.some((risk) => risk.severity === 'HIGH') ? 'AT_RISK' : 'FEASIBLE';
  return plan.recoveryPlan?.meetsTarget ? 'AT_RISK' : 'NOT_FEASIBLE';
}

function verdictReason(
  verdict: AssessmentVerdict,
  plan: DeliveryPlan,
  issues: ValidationIssue[],
  meetsTarget: boolean
): string {
  if (verdict === 'NOT_ENOUGH_DATA') {
    return issues.find((issue) => issue.severity === 'ERROR')?.message ?? 'Required planning evidence is unavailable.';
  }
  const skillGap = plan.risks.find((risk) => risk.code === 'SKILL_GAP');
  if (skillGap) return skillGap.message;

  const completion = plan.schedule?.completionDate;
  const target = plan.targetDate === 'unknown' ? undefined : plan.targetDate;
  const shortGroups = plan.feasibility.groups.filter((group) => group.shortfallHours > 0);
  const problems: string[] = [];
  if (completion && target && completion > target) {
    problems.push(
      `the earliest calculable completion is ${formatShortDate(completion)}, after the ${formatShortDate(target)} target`
    );
  } else if (!completion) {
    problems.push('the remaining work cannot be scheduled to completion');
  }
  if (shortGroups.length) {
    const listed = shortGroups.slice(0, 3).map((group) => `${formatHours(group.shortfallHours)} for ${group.key}`);
    const more = shortGroups.length > 3 ? ` and ${shortGroups.length - 3} more skill group(s)` : '';
    problems.push(`qualified capacity is short by ${listed.join(', ')}${more}`);
  }

  if (meetsTarget) {
    const high = plan.risks.filter((risk) => risk.severity === 'HIGH').length;
    return high
      ? `The plan meets the target, but ${high} high-severity risk(s) need attention.`
      : 'The plan meets the target with current staffing, availability, and dependency forecasts.';
  }
  const problemText = problems.length
    ? `Currently ${problems.join(', and ')}.`
    : 'The current plan does not meet the target.';
  const recovery = plan.recoveryPlan;
  if (recovery?.meetsTarget) {
    const count = recovery.recommendationIds.length;
    const after = recovery.effect.completionAfter
      ? ` (completion ${formatShortDate(recovery.effect.completionAfter)})`
      : '';
    return `${problemText} ${count === 1 ? 'One recommended action meets' : `${count} recommended actions together meet`} the target${after}.`;
  }
  return `${problemText} No evaluated combination of actions meets the target.`;
}

function buildLimitations(
  requestKind: ValidationOptions['requestKind'],
  planningWindow: PlanningDataset['planningWindow'],
  requestedTargetDate: string | undefined
): string[] {
  if (planningWindow?.capacityGranularity === 'AGGREGATE') {
    if (requestKind === 'DELIVERY_FORECAST')
      return ['Earliest delivery date is not calculated from aggregate capacity.'];
    if (requestedTargetDate && requestedTargetDate < planningWindow.endDate) {
      return [
        'The capacity is aggregate for the full planning window and is not date-sliced to the requested deadline.'
      ];
    }
  }
  return ['Completion dates are deterministic projections from recorded data, not delivery probabilities.'];
}
