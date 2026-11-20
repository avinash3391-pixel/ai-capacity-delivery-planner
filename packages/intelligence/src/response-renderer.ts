import type { ValidatedAssessment, ValidationIssue } from '@planner/domain';

export function renderDeliveryAssessment(assessment: ValidatedAssessment): string {
  const { evidence } = assessment;
  const isForecast = evidence.issues.some((issue) => issue.code === 'UNSUPPORTED_FORECAST');
  const verdict = verdictLabel(assessment.verdict);
  const lines = [
    `**Decision: ${verdict}**`,
    assessment.reason,
    '',
    ...renderDateContext(assessment),
    '',
    ...renderCapacity(evidence),
    ''
  ];

  if (isForecast) {
    lines.push('**Earliest delivery date**', 'Not determinable from the current planning data.', '');
  }

  const blockingIssues = evidence.issues.filter((issue) => issue.severity === 'ERROR');
  if (blockingIssues.length) {
    lines.push('**Why the date cannot be confirmed**', ...blockingIssues.map((issue) => `- ${issue.message}`), '');
  }

  if (evidence.plan.risks.length) {
    lines.push(
      '**Known planning risks**',
      ...evidence.plan.risks.map((risk) => `- ${risk.severity}: ${risk.message}`),
      ''
    );
  }

  const actions =
    assessment.verdict === 'NOT_ENOUGH_DATA'
      ? requiredDataActions(blockingIssues)
      : evidence.plan.recommendations
          .slice(0, 3)
          .map((recommendation) => `${recommendation.title} - ${recommendation.impact}`);
  if (actions.length) {
    lines.push('**Manager actions**', ...actions.map((action) => `- ${action}`), '');
  }

  lines.push(...renderDataStatus(assessment));
  lines.push(
    '',
    `_Planning risk index: ${evidence.plan.healthScore}/100. This deterministic index is not a delivery probability._`
  );

  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function renderDateContext(assessment: ValidatedAssessment): string[] {
  const { dates } = assessment.evidence;
  const lines = ['**Date context**'];
  lines.push(`- As of: ${formatDate(dates.asOfDate, 'not configured')}`);
  if (dates.requestedTargetDate) {
    lines.push(
      `- Requested delivery date: ${formatDate(dates.requestedTargetDate)}${dates.isRequestedTargetStale ? ' (stale)' : ''}`
    );
  }
  lines.push(
    `- Configured epic target: ${formatDate(dates.configuredTargetDate, 'not configured')}${dates.isConfiguredTargetStale ? ' (stale)' : ''}`
  );
  lines.push(`- Capacity window: ${formatRange(dates.planningWindow?.startDate, dates.planningWindow?.endDate)}`);
  return lines;
}

function renderCapacity(evidence: ValidatedAssessment['evidence']): string[] {
  const { capacity } = evidence;
  const period =
    capacity.periodStart && capacity.periodEnd
      ? `${formatDate(capacity.periodStart)} to ${formatDate(capacity.periodEnd)}`
      : 'period not configured';
  const gapLabel = capacity.gapHours < 0 ? `${Math.abs(capacity.gapHours)} h short` : `${capacity.gapHours} h surplus`;

  return [
    '**Capacity evidence**',
    `- Scope: ${capacity.teamName}, ${period}`,
    `- Available: ${capacity.formula}`,
    `- Epic remaining effort: ${capacity.requiredHours} h`,
    `- Gap for this scope: ${gapLabel}`
  ];
}

function renderDataStatus(assessment: ValidatedAssessment): string[] {
  const { evidence } = assessment;
  const freshness = evidence.sources
    .map(
      (source) =>
        `${source.source}: ${source.freshness.toLowerCase()}${source.refreshedAt ? ` at ${source.refreshedAt}` : ''}`
    )
    .join('; ');
  const warnings = evidence.issues.filter((issue) => issue.severity === 'WARNING').map((issue) => `- ${issue.message}`);

  return [
    '**Data status**',
    `- Sources: ${freshness || 'not provided'}`,
    `- Dataset: ${evidence.plan.teamName} ${evidence.sources.some((source) => source.source === 'MOCK') ? 'mock snapshot' : 'configured source data'}`,
    ...warnings
  ];
}

function requiredDataActions(issues: ValidationIssue[]): string[] {
  const actions = new Set<string>();
  for (const issue of issues) {
    if (issue.code === 'DATE_LEVEL_CAPACITY_REQUIRED') {
      actions.add('Provide daily or weekly capacity allocations through the requested date.');
    }
    if (issue.code === 'MISSING_PLANNING_WINDOW' || issue.code === 'INVALID_PLANNING_WINDOW') {
      actions.add('Configure the start and end dates, workdays, and capacity granularity for the planning window.');
    }
    if (issue.code === 'STALE_CONFIGURED_TARGET' || issue.code === 'STALE_REQUESTED_TARGET') {
      actions.add('Refresh or reconfirm the relevant delivery target before making a commitment.');
    }
    if (issue.code === 'INCONSISTENT_EPIC_EFFORT') {
      actions.add('Reconcile the epic remaining effort with its linked child work.');
    }
    if (issue.code === 'UNSUPPORTED_FORECAST') {
      actions.add(
        'Add dated capacity, leave, dependency forecasts, and a working calendar to calculate an earliest delivery date.'
      );
    }
    if (issue.code === 'MISSING_DEPENDENCY' || issue.code === 'MISSING_WORK_ITEM') {
      actions.add('Repair the missing work or dependency reference in the source data.');
    }
  }
  if (!actions.size) actions.add('Refresh the required planning evidence and reassess the date.');
  return [...actions];
}

function verdictLabel(verdict: ValidatedAssessment['verdict']): string {
  return {
    FEASIBLE: 'FEASIBLE',
    AT_RISK: 'AT RISK',
    NOT_FEASIBLE: 'NOT FEASIBLE',
    NOT_ENOUGH_DATA: 'NOT ENOUGH CURRENT DATA'
  }[verdict];
}

function formatRange(startDate: string | undefined, endDate: string | undefined): string {
  if (!startDate || !endDate) return 'not configured';
  return `${formatDate(startDate)} to ${formatDate(endDate)}`;
}

function formatDate(value: string | undefined, fallback = 'not provided'): string {
  if (!value) return fallback;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return `${value} (invalid date)`;
  const human = new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date);
  return `${human} (${value})`;
}
