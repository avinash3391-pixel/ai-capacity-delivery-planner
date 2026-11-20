import { describe, expect, it } from 'vitest';
import { mockPlanningDataset, mockPlanningDatasets } from '@planner/fixtures';
import type { PlanningDataset } from '@planner/domain';
import { buildDeliveryPlan } from '../src/planner.js';
import { validateDeliveryAssessment, type ValidationOptions } from '../src/response-validator.js';

function assess(dataset: PlanningDataset, options: ValidationOptions = {}) {
  const plan = buildDeliveryPlan(dataset, 'PDS-117632', { targetDate: options.requestedTargetDate });
  return validateDeliveryAssessment(dataset, plan, 'PDS-117632', options);
}

describe('delivery response validation', () => {
  it('returns AT RISK when one evaluated action meets the target', () => {
    const result = assess(structuredClone(mockPlanningDataset), { requestedTargetDate: '2026-12-17' });

    expect(result.verdict).toBe('AT_RISK');
    expect(result.reason).toContain('One recommended action meets the target (completion Dec 17)');
    expect(result.evidence.schedule).toMatchObject({ earliestCompletionDate: '2026-12-21', meetsTarget: false });
  });

  it('assesses an earlier requested date against date-level capacity', () => {
    const result = assess(structuredClone(mockPlanningDataset), { requestedTargetDate: '2026-11-30' });

    expect(result.evidence.dates.requestedTargetDate).toBe('2026-11-30');
    expect(result.evidence.dates.configuredTargetDate).toBe('2026-12-17');
    expect(result.evidence.capacity.periodEnd).toBe('2026-11-30');
    expect(result.verdict).toBe('NOT_FEASIBLE');
  });

  it('marks a stale configured date without replacing the requested date', () => {
    const dataset = structuredClone(mockPlanningDataset);
    const epic = dataset.workItems.find((item) => item.id === 'PDS-117632');
    if (epic) epic.targetDate = '2026-10-30';

    const result = assess(dataset, { requestedTargetDate: '2026-12-17' });

    expect(result.evidence.dates.isConfiguredTargetStale).toBe(true);
    expect(result.evidence.issues).toContainEqual(
      expect.objectContaining({ code: 'STALE_CONFIGURED_TARGET', severity: 'WARNING' })
    );
  });

  it('does not reuse an aggregate capacity window for an earlier requested date', () => {
    const dataset = structuredClone(mockPlanningDataset);
    if (dataset.planningWindow) dataset.planningWindow.capacityGranularity = 'AGGREGATE';

    const result = assess(dataset, { requestedTargetDate: '2026-11-25' });

    expect(result.verdict).toBe('NOT_ENOUGH_DATA');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'DATE_LEVEL_CAPACITY_REQUIRED' }));
  });

  it('requires a planning window before assessing delivery', () => {
    const dataset = structuredClone(mockPlanningDataset);
    dataset.planningWindow = undefined;

    expect(assess(dataset).evidence.issues).toContainEqual(
      expect.objectContaining({ code: 'MISSING_PLANNING_WINDOW' })
    );
  });

  it('exposes a numerically reconcilable capacity formula', () => {
    const { capacity } = assess(structuredClone(mockPlanningDataset)).evidence;

    expect(capacity.formula).toBe(
      '640 h gross - 40 h leave - 75 h recurring overhead - 40 h other assigned work = 485 h available'
    );
    expect(capacity.availableHours - capacity.requiredHours).toBe(capacity.gapHours);
    expect(capacity.skillShortfallHours).toBe(12);
  });

  it('answers a forecast from the schedule and leads with the date', () => {
    const result = assess(structuredClone(mockPlanningDataset), { requestKind: 'DELIVERY_FORECAST' });

    expect(result.reason).toMatch(/^Earliest calculable completion: Dec 21 \(2026-12-21\)/);
  });

  it('refuses a forecast from aggregate capacity', () => {
    const dataset = structuredClone(mockPlanningDataset);
    if (dataset.planningWindow) dataset.planningWindow.capacityGranularity = 'AGGREGATE';

    const result = assess(dataset, { requestKind: 'DELIVERY_FORECAST' });

    expect(result.verdict).toBe('NOT_ENOUGH_DATA');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'UNSUPPORTED_FORECAST' }));
  });

  it('returns NOT ENOUGH DATA when a dependency forecast is missing', () => {
    const result = assess(structuredClone(mockPlanningDatasets.degraded));

    expect(result.verdict).toBe('NOT_ENOUGH_DATA');
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'MISSING_DEPENDENCY_FORECAST' }));
    expect(result.evidence.issues).toContainEqual(expect.objectContaining({ code: 'STALE_SOURCE_DATA' }));
  });

  it.each([
    ['enriched', 'AT_RISK'],
    ['not-feasible', 'NOT_FEASIBLE']
  ] as const)('classifies the %s scenario as %s', (name, verdict) => {
    expect(assess(structuredClone(mockPlanningDatasets[name])).verdict).toBe(verdict);
  });
});
