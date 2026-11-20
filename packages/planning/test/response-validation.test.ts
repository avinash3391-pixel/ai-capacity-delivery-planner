import { describe, expect, it } from 'vitest';
import { mockPlanningDataset } from '@planner/fixtures';
import { buildDeliveryPlan } from '../src/planner.js';
import { validateDeliveryAssessment } from '../src/response-validator.js';

function completeDataset() {
  const dataset = structuredClone(mockPlanningDataset);
  dataset.asOfDate = '2026-11-20';
  dataset.planningWindow = {
    startDate: '2026-11-20',
    endDate: '2026-11-30',
    hoursPerWorkday: 8,
    workdaysPerWeek: 5,
    capacityGranularity: 'DAILY'
  };
  dataset.sourceTimestamps = { mock: '2026-11-20T09:00:00Z' };
  const epic = dataset.workItems.find((item) => item.id === 'PDS-117632');
  if (epic) epic.targetDate = '2026-11-30';
  return dataset;
}

describe('delivery response validation', () => {
  it('preserves the requested target separately from the configured epic target', () => {
    const dataset = completeDataset();
    const plan = buildDeliveryPlan(dataset);

    const result = validateDeliveryAssessment(dataset, plan, 'PDS-117632', {
      requestedTargetDate: '2026-11-30'
    });

    expect(result.evidence.dates.requestedTargetDate).toBe('2026-11-30');
    expect(result.evidence.dates.configuredTargetDate).toBe('2026-11-30');
    expect(result.verdict).toBe('AT_RISK');
  });

  it('marks a stale configured date without replacing the requested date', () => {
    const dataset = completeDataset();
    const epic = dataset.workItems.find((item) => item.id === 'PDS-117632');
    if (epic) epic.targetDate = '2026-10-30';

    const result = validateDeliveryAssessment(dataset, buildDeliveryPlan(dataset), 'PDS-117632', {
      requestedTargetDate: '2026-11-30'
    });

    expect(result.evidence.dates.isConfiguredTargetStale).toBe(true);
    expect(result.evidence.dates.requestedTargetDate).toBe('2026-11-30');
    expect(result.evidence.dates.configuredTargetDate).toBe('2026-10-30');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'STALE_CONFIGURED_TARGET' }));
  });

  it('does not reuse an aggregate capacity window for an earlier requested date', () => {
    const dataset = completeDataset();
    const window = dataset.planningWindow;
    if (!window) throw new Error('The test fixture must define a planning window.');
    window.capacityGranularity = 'AGGREGATE';

    const result = validateDeliveryAssessment(dataset, buildDeliveryPlan(dataset), 'PDS-117632', {
      requestedTargetDate: '2026-11-25'
    });

    expect(result.verdict).toBe('NOT_ENOUGH_DATA');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'DATE_LEVEL_CAPACITY_REQUIRED' }));
  });

  it('requires a planning window before assessing delivery', () => {
    const dataset = completeDataset();
    dataset.planningWindow = undefined;

    const result = validateDeliveryAssessment(dataset, buildDeliveryPlan(dataset), 'PDS-117632');

    expect(result.verdict).toBe('NOT_ENOUGH_DATA');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'MISSING_PLANNING_WINDOW' }));
  });

  it('exposes a numerically reconcilable capacity formula', () => {
    const dataset = completeDataset();

    const result = validateDeliveryAssessment(dataset, buildDeliveryPlan(dataset), 'PDS-117632');

    expect(result.evidence.capacity.formula).toBe(
      '640 h gross - 120 h unavailable - 238 h committed = 282 h available'
    );
    expect(result.evidence.capacity.availableHours - result.evidence.capacity.requiredHours).toBe(
      result.evidence.capacity.gapHours
    );
  });

  it('does not present a fixed target as an earliest-delivery forecast', () => {
    const dataset = completeDataset();

    const result = validateDeliveryAssessment(dataset, buildDeliveryPlan(dataset), 'PDS-117632', {
      requestKind: 'DELIVERY_FORECAST'
    });

    expect(result.verdict).toBe('NOT_ENOUGH_DATA');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'UNSUPPORTED_FORECAST' }));
  });
});
