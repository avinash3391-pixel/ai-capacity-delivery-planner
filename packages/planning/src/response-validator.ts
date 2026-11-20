import type {
  AssessmentEvidence,
  AssessmentVerdict,
  SourceEvidence,
  ValidatedAssessment,
  ValidationIssue,
  DeliveryPlan,
  PlanningDataset
} from '@planner/domain';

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
      message: 'A start and end date are required for the capacity figures used in this assessment.'
    });
  } else if (
    !isIsoDate(planningWindow.startDate) ||
    !isIsoDate(planningWindow.endDate) ||
    planningWindow.startDate > planningWindow.endDate
  ) {
    issues.push({
      code: 'INVALID_PLANNING_WINDOW',
      severity: 'ERROR',
      message: 'The configured planning window is not a valid ordered date range.'
    });
  }

  const isConfiguredTargetStale = Boolean(asOfDate && configuredTargetDate && configuredTargetDate < asOfDate);
  const isRequestedTargetStale = Boolean(asOfDate && requestedTargetDate && requestedTargetDate < asOfDate);

  if (isConfiguredTargetStale) {
    issues.push({
      code: 'STALE_CONFIGURED_TARGET',
      severity: requestedTargetDate ? 'WARNING' : 'ERROR',
      message: `Configured epic target ${configuredTargetDate} is before the data as-of date ${asOfDate}.`,
      source: epicId
    });
  }

  if (isRequestedTargetStale) {
    issues.push({
      code: 'STALE_REQUESTED_TARGET',
      severity: 'ERROR',
      message: `Requested delivery date ${requestedTargetDate} is before the data as-of date ${asOfDate}.`
    });
  }

  const assessedTarget = requestedTargetDate ?? configuredTargetDate;
  if (planningWindow && assessedTarget) {
    if (assessedTarget < planningWindow.startDate || assessedTarget > planningWindow.endDate) {
      issues.push({
        code: 'TARGET_OUTSIDE_PLANNING_WINDOW',
        severity: 'ERROR',
        message: `${assessedTarget} is outside the configured capacity window ${planningWindow.startDate} to ${planningWindow.endDate}.`
      });
    } else if (planningWindow.capacityGranularity === 'AGGREGATE' && assessedTarget < planningWindow.endDate) {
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

    const childItems = dataset.workItems.filter((item) => item.parentWorkItemId === epic.id);
    const childRemainingHours = childItems.reduce((sum, item) => sum + item.remainingHours, 0);
    if (childItems.length > 0 && childRemainingHours !== epic.remainingHours) {
      issues.push({
        code: 'INCONSISTENT_EPIC_EFFORT',
        severity: 'ERROR',
        message: `${epic.id} reports ${epic.remainingHours} h remaining, but linked child work totals ${childRemainingHours} h.`,
        source: epic.id
      });
    }
  }

  if (requestKind === 'DELIVERY_FORECAST') {
    issues.push({
      code: 'UNSUPPORTED_FORECAST',
      severity: 'ERROR',
      message:
        'An earliest delivery date cannot be calculated from the current aggregate snapshot without dated capacity, dependency, and working-calendar data.'
    });
  }

  const sources = buildSourceEvidence(dataset, asOfDate, issues);
  const capacity: AssessmentEvidence['capacity'] = {
    scope: 'TEAM_PLANNING_WINDOW',
    teamName: dataset.teamName,
    periodStart: planningWindow?.startDate,
    periodEnd: planningWindow?.endDate,
    grossHours: plan.capacity.totalCapacityHours,
    unavailableHours: plan.capacity.unavailableHours,
    committedHours: plan.capacity.committedHours,
    availableHours: plan.capacity.availableHours,
    requiredHours: plan.capacity.requiredHours,
    gapHours: plan.capacity.capacityGapHours,
    formula: `${plan.capacity.totalCapacityHours} h gross - ${plan.capacity.unavailableHours} h unavailable - ${plan.capacity.committedHours} h committed = ${plan.capacity.availableHours} h available`
  };

  const evidence: AssessmentEvidence = {
    epicId,
    requestedTargetDate,
    plan,
    dates: {
      asOfDate,
      requestedTargetDate,
      configuredTargetDate,
      planningWindow: planningWindow
        ? {
            startDate: planningWindow.startDate,
            endDate: planningWindow.endDate
          }
        : undefined,
      isConfiguredTargetStale,
      isRequestedTargetStale
    },
    capacity,
    issues,
    sources,
    limitations: buildLimitations(requestKind, planningWindow, requestedTargetDate)
  };

  const verdict = chooseVerdict(plan, issues);
  return {
    verdict,
    reason: verdictReason(verdict, plan, issues),
    evidence
  };
}

function buildSourceEvidence(
  dataset: PlanningDataset,
  asOfDate: string | undefined,
  issues: ValidationIssue[]
): SourceEvidence[] {
  const labels = dataset.dataSource === 'REAL' ? (['JIRA', 'WORKDAY', 'AHA'] as const) : (['MOCK'] as const);
  return labels.map((source) => {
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
  const refreshedTime = Date.parse(timestamp);
  return asOfTime - refreshedTime <= SOURCE_STALE_AFTER_MS ? 'CURRENT' : 'STALE';
}

function chooseVerdict(plan: DeliveryPlan, issues: ValidationIssue[]): AssessmentVerdict {
  if (issues.some((issue) => issue.severity === 'ERROR')) return 'NOT_ENOUGH_DATA';
  if (plan.risks.some((risk) => risk.code === 'SKILL_GAP')) return 'NOT_FEASIBLE';
  if (plan.capacity.capacityGapHours < -40) return 'NOT_FEASIBLE';
  if (plan.risks.length > 0 || plan.capacity.capacityGapHours < 0) return 'AT_RISK';
  return 'FEASIBLE';
}

function verdictReason(verdict: AssessmentVerdict, plan: DeliveryPlan, issues: ValidationIssue[]): string {
  if (verdict === 'NOT_ENOUGH_DATA') {
    return issues.find((issue) => issue.severity === 'ERROR')?.message ?? 'Required planning evidence is unavailable.';
  }
  if (verdict === 'NOT_FEASIBLE') {
    return (
      plan.risks.find((risk) => risk.code === 'SKILL_GAP')?.message ??
      `The current capacity gap is ${Math.abs(plan.capacity.capacityGapHours)} hours.`
    );
  }
  if (verdict === 'AT_RISK')
    return 'Delivery requires mitigation of the identified capacity, skill, or dependency risks.';
  return 'The loaded evidence supports delivery within the configured planning window.';
}

function buildLimitations(
  requestKind: ValidationOptions['requestKind'],
  planningWindow: PlanningDataset['planningWindow'],
  requestedTargetDate: string | undefined
): string[] {
  if (requestKind === 'DELIVERY_FORECAST') {
    return ['Earliest delivery date is not calculated from this aggregate snapshot.'];
  }
  if (
    planningWindow?.capacityGranularity === 'AGGREGATE' &&
    requestedTargetDate &&
    requestedTargetDate < planningWindow.endDate
  ) {
    return ['The capacity is aggregate for the full planning window and is not date-sliced to the requested deadline.'];
  }
  return [];
}

function isIsoDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
