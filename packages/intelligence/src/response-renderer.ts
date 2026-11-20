import type { ValidatedAssessment, ValidationIssue } from '@planner/domain';
import { formatDisplayDate, formatHours, formatShortDate } from '@planner/planning';

const MAX_RISKS = 8;
const MAX_OPTIONS = 3;

export function renderDeliveryAssessment(assessment: ValidatedAssessment): string {
  const { evidence } = assessment;
  const blockingIssues = evidence.issues.filter((issue) => issue.severity === 'ERROR');
  const lines = [
    `**Decision: ${verdictLabel(assessment.verdict)}**`,
    assessment.reason,
    '',
    ...renderDateContext(assessment),
    '',
    ...renderForecast(assessment),
    '',
    ...renderCapacity(assessment),
    '',
    ...renderSkillCoverage(assessment),
    ''
  ];

  if (blockingIssues.length) {
    lines.push('**Why the date cannot be confirmed**', ...blockingIssues.map((issue) => `- ${issue.message}`), '');
  }

  const risks = evidence.plan.risks.filter((risk) => risk.severity !== 'LOW').slice(0, MAX_RISKS);
  if (risks.length) {
    lines.push('**Key planning risks**', ...risks.map((risk) => `- ${risk.severity}: ${risk.message}`), '');
  }

  if (assessment.verdict === 'NOT_ENOUGH_DATA') {
    lines.push('**Manager actions**', ...requiredDataActions(blockingIssues).map((action) => `- ${action}`), '');
  } else {
    lines.push(...renderRecovery(assessment));
  }

  const assumptions = [...new Set(evidence.assumptions)];
  if (assumptions.length) lines.push('**Assumptions**', ...assumptions.map((item) => `- ${item}`), '');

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
  const lines = ['**Date context**', `- As of: ${formatDisplayDate(dates.asOfDate, 'not configured')}`];
  if (dates.requestedTargetDate) {
    lines.push(
      `- Requested delivery date: ${formatDisplayDate(dates.requestedTargetDate)}${dates.isRequestedTargetStale ? ' (stale)' : ''}`
    );
  }
  lines.push(
    `- Configured epic target: ${formatDisplayDate(dates.configuredTargetDate, 'not configured')}${dates.isConfiguredTargetStale ? ' (stale)' : ''}`,
    `- Planning window: ${formatRange(dates.planningWindow?.startDate, dates.planningWindow?.endDate)}`
  );
  return lines;
}

function renderForecast(assessment: ValidatedAssessment): string[] {
  const { schedule } = assessment.evidence;
  const target = assessment.evidence.plan.targetDate;
  if (!schedule.earliestCompletionDate) {
    return ['**Earliest delivery date**', 'Not determinable from the current planning data.'];
  }
  const comparison =
    target === 'unknown'
      ? ''
      : schedule.earliestCompletionDate <= target
        ? ` (on or before the ${formatShortDate(target)} target)`
        : ` (after the ${formatShortDate(target)} target)`;
  const lines = [
    '**Earliest delivery date**',
    `- Earliest calculable completion: ${formatDisplayDate(schedule.earliestCompletionDate)}${comparison}`
  ];
  if (schedule.criticalPath.length) lines.push(`- Driven by: ${schedule.criticalPath.join(' -> ')}`);
  const forecast = schedule.forecast;
  if (forecast?.status === 'OK' && forecast.p50) {
    const label =
      forecast.calibration === 'BACKTESTED'
        ? 'backtested against past work'
        : 'not yet calibrated, so treat it as a range rather than a probability';
    lines.push(
      `- Simulated range from ${forecast.historySampleSize} past estimate-vs-actual records (${label}): typical ${formatDisplayDate(forecast.p50)}, cautious ${forecast.p85 ? formatDisplayDate(forecast.p85) : 'beyond the simulated horizon'}`
    );
  } else if (forecast?.status === 'INSUFFICIENT_HISTORY') {
    lines.push('- Simulated range: not shown until at least 6 completed items have both estimates and actuals.');
  }
  return lines;
}

function renderCapacity(assessment: ValidatedAssessment): string[] {
  const { capacity, plan } = assessment.evidence;
  const gap =
    capacity.gapHours < 0 ? `${formatHours(-capacity.gapHours)} short` : `${formatHours(capacity.gapHours)} surplus`;
  return [
    '**Capacity evidence**',
    `- Assessment period: ${formatRange(capacity.periodStart, capacity.periodEnd)}, ${plan.window.workingDays} working days at ${formatHours(plan.window.hoursPerWorkday)} per day`,
    `- Available for epic work: ${capacity.formula}`,
    `- Epic remaining effort: ${formatHours(capacity.requiredHours)}`,
    `- Pooled team balance: ${gap}`,
    `- Skill-aware shortfall: ${formatHours(capacity.skillShortfallHours)}`
  ];
}

function renderSkillCoverage(assessment: ValidatedAssessment): string[] {
  const { feasibility } = assessment.evidence.plan;
  if (!feasibility.groups.length) return [];
  const lines = ['**Skill coverage**'];
  for (const group of feasibility.groups) {
    const people = group.qualifiedPeople.length
      ? group.qualifiedPeople
          .filter((person) => person.allocatedHours > 0)
          .map((person) => `${person.employeeName} ${formatHours(person.allocatedHours)}`)
          .join(', ')
      : 'no qualified person';
    const status = group.shortfallHours > 0 ? `${formatHours(group.shortfallHours)} short` : 'covered';
    lines.push(`- ${group.key}: ${formatHours(group.demandHours)} needed; ${people || 'unallocated'}; ${status}`);
  }
  if (feasibility.shortfallHours > 0 && feasibility.unusedCapacity.length) {
    lines.push(
      `- Spare hours that cannot cover the shortfall (skills do not match): ${feasibility.unusedCapacity
        .map((entry) => `${entry.employeeName} ${formatHours(entry.hours)}`)
        .join(', ')}`
    );
  }
  return lines;
}

function renderRecovery(assessment: ValidatedAssessment): string[] {
  const { plan } = assessment.evidence;
  const lines: string[] = [];
  const recovery = plan.recoveryPlan;
  if (recovery) {
    const outcome = recovery.meetsTarget ? 'meets the target' : 'does not meet the target';
    lines.push(`**Recommended recovery plan (${outcome} when applied together)**`);
    recovery.recommendationIds.forEach((id, index) => {
      const recommendation = plan.recommendations.find((entry) => entry.id === id);
      if (!recommendation) return;
      lines.push(`${index + 1}. ${recommendation.title}`, `   Trade-off: ${recommendation.tradeOff}`);
    });
    const effect = recovery.effect;
    lines.push(
      `- Combined effect: skill shortfall ${formatHours(effect.shortfallBeforeHours)} -> ${formatHours(effect.shortfallAfterHours)}; earliest completion ${completionLabel(effect.completionBefore)} -> ${completionLabel(effect.completionAfter)}`,
      ''
    );
  }
  const options = plan.recommendations
    .filter((entry) => !recovery?.recommendationIds.includes(entry.id))
    .slice(0, MAX_OPTIONS);
  if (options.length) {
    lines.push(
      '**Other options**',
      ...options.map((entry) => `- ${entry.title}: ${entry.impact} Trade-off: ${entry.tradeOff}`),
      ''
    );
  }
  return lines;
}

function completionLabel(date: string | undefined): string {
  return date ? formatDisplayDate(date) : 'not calculable';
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

export function requiredDataActions(issues: ValidationIssue[]): string[] {
  const actions = new Set<string>();
  for (const issue of issues) {
    switch (issue.code) {
      case 'DATE_LEVEL_CAPACITY_REQUIRED':
        actions.add('Provide daily or weekly capacity allocations through the requested date.');
        break;
      case 'MISSING_PLANNING_WINDOW':
      case 'INVALID_PLANNING_WINDOW':
        actions.add('Configure the start and end dates, workdays, and capacity granularity for the planning window.');
        break;
      case 'STALE_CONFIGURED_TARGET':
      case 'STALE_REQUESTED_TARGET':
        actions.add('Refresh or reconfirm the relevant delivery target before making a commitment.');
        break;
      case 'INCONSISTENT_EPIC_EFFORT':
        actions.add('Reconcile the epic remaining effort with its linked child work.');
        break;
      case 'MISSING_DEPENDENCY_FORECAST':
        actions.add(`Ask the owning team for a forecast date: ${issue.message}`);
        break;
      case 'UNSUPPORTED_FORECAST':
        actions.add(
          'Add dated capacity, leave, dependency forecasts, and a working calendar to calculate an earliest delivery date.'
        );
        break;
      case 'MISSING_DEPENDENCY':
      case 'MISSING_WORK_ITEM':
        actions.add('Repair the missing work or dependency reference in the source data.');
        break;
      case 'SOURCE_UNAVAILABLE':
        actions.add(`Restore the ${issue.source ?? 'source'} connection, then refresh: ${issue.message}`);
        break;
      default:
        break;
    }
  }
  if (!actions.size) actions.add('Refresh the required planning evidence and reassess the date.');
  return [...actions];
}

export function verdictLabel(verdict: ValidatedAssessment['verdict']): string {
  return {
    FEASIBLE: 'FEASIBLE',
    AT_RISK: 'AT RISK',
    NOT_FEASIBLE: 'NOT FEASIBLE',
    NOT_ENOUGH_DATA: 'NOT ENOUGH CURRENT DATA'
  }[verdict];
}

function formatRange(startDate: string | undefined, endDate: string | undefined): string {
  if (!startDate || !endDate) return 'not configured';
  return `${formatDisplayDate(startDate)} to ${formatDisplayDate(endDate)}`;
}
