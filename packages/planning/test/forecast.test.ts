import { describe, expect, it } from 'vitest';
import { mockPlanningDataset, mockPlanningDatasets } from '@planner/fixtures';
import { estimateEffort } from '../src/estimation.js';
import {
  backtestEstimateError,
  bootstrapEffortQuantiles,
  createRandom,
  estimateErrorRatios,
  quantile
} from '../src/forecast.js';
import { buildDeliveryPlan, compareScenario } from '../src/planner.js';

const RUNS = 200;

describe('Monte Carlo forecast', () => {
  it('is deterministic for a seed and orders the range around the deterministic schedule', () => {
    const first = buildDeliveryPlan(mockPlanningDataset, undefined, { includeForecast: true, forecastRuns: RUNS });
    const second = buildDeliveryPlan(mockPlanningDataset, undefined, { includeForecast: true, forecastRuns: RUNS });
    const forecast = first.forecast;

    expect(forecast).toEqual(second.forecast);
    expect(forecast).toMatchObject({ status: 'OK', runs: RUNS, historySampleSize: 8, calibration: 'UNCALIBRATED' });
    expect(forecast?.p50 && forecast.p85 && forecast.p50 <= forecast.p85).toBe(true);
    expect(forecast?.p50 && forecast.p50 >= '2026-12-17').toBe(true);
  });

  it('stays uncalibrated until enough backtest points exist', () => {
    expect(backtestEstimateError(mockPlanningDataset.history ?? [])).toMatchObject({ points: 3, calibrated: false });
  });

  it('refuses to simulate without enough history or a schedulable plan', () => {
    const sparse = structuredClone(mockPlanningDataset);
    sparse.history = sparse.history?.slice(0, 3);

    expect(buildDeliveryPlan(sparse, undefined, { includeForecast: true }).forecast?.status).toBe(
      'INSUFFICIENT_HISTORY'
    );
    expect(
      buildDeliveryPlan(mockPlanningDatasets.degraded, undefined, { includeForecast: true }).forecast?.status
    ).toBe('NOT_SCHEDULABLE');
  });

  it('provides reproducible statistics helpers', () => {
    const random = createRandom(1);
    const again = createRandom(1);
    expect([random(), random()]).toEqual([again(), again()]);
    expect(quantile([31, 44, 61], 0.25)).toBe(37.5);
    expect(estimateErrorRatios(mockPlanningDataset.history ?? [])).toHaveLength(8);
    const quantiles = bootstrapEffortQuantiles([1, 1, 1, 1, 1, 1], [10, 20], { runs: 100 });
    expect(quantiles).toEqual({ '0.5': 30, '0.85': 30 });
  });
});

describe('effort estimation', () => {
  it('estimates from similar completed work with evidence', () => {
    const estimate = estimateEffort(mockPlanningDataset, {
      title: 'Java service validation',
      requiredSkills: ['Java']
    });

    expect(estimate).toMatchObject({ status: 'OK', sampleSize: 3, p25Hours: 37.5, p50Hours: 44, p75Hours: 52.5 });
    expect(estimate.evidence.map((entry) => entry.id)).toEqual(['PDS-116820', 'PDS-116922', 'PDS-116944']);
  });

  it('declines to estimate from too little similar history', () => {
    const estimate = estimateEffort(mockPlanningDataset, {
      title: 'Mobile push notifications',
      requiredSkills: ['Swift']
    });

    expect(estimate.status).toBe('INSUFFICIENT_HISTORY');
  });
});

describe('scenario comparison', () => {
  it('compares baseline and scenario outcomes without mutating the input', () => {
    const before = JSON.stringify(mockPlanningDataset);
    const comparison = compareScenario(mockPlanningDataset, [
      { kind: 'ADD_LEAVE', employeeId: 'resource-b', startDate: '2026-12-01', endDate: '2026-12-11' }
    ]);

    expect(JSON.stringify(mockPlanningDataset)).toBe(before);
    expect(comparison.operations).toEqual(['Resource B unavailable 2026-12-01 to 2026-12-11']);
    expect(comparison.baseline).toMatchObject({ completionDate: '2026-12-21', shortfallHours: 12 });
    expect(comparison.scenario).toMatchObject({ completionDate: '2027-01-01', shortfallHours: 75 });
    expect(comparison.completionShiftDays).toBe(11);
  });
});
