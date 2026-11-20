import type {
  CompletedWorkRecord,
  CompletionForecast,
  EstimateBacktest,
  PlanningDataset,
  SkillFeasibility
} from '@planner/domain';
import { roundHours } from './dates.js';
import { buildCapacityLookup, buildSchedule } from './scheduler.js';

export const MIN_HISTORY_RECORDS = 6;
const MIN_BACKTEST_TRAINING = 5;
const MIN_BACKTEST_POINTS = 20;
const CALIBRATION_TOLERANCE = 0.1;
export const DEFAULT_FORECAST_RUNS = 500;
export const DEFAULT_FORECAST_SEED = 20_261_120;

/** Deterministic PRNG (mulberry32) so forecasts are reproducible for a given seed. */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Linear-interpolated quantile of an ascending array. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return Number.NaN;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export function estimateErrorRatios(history: CompletedWorkRecord[]): number[] {
  return history
    .filter((record) => record.estimateHours > 0)
    .map((record) => record.actualHours / record.estimateHours);
}

/** Rolling-origin backtest: each record's P85 effort is predicted from earlier records only. */
export function backtestEstimateError(history: CompletedWorkRecord[]): EstimateBacktest {
  const ordered = [...history].sort(
    (a, b) => a.completedDate.localeCompare(b.completedDate) || a.id.localeCompare(b.id)
  );
  let points = 0;
  let hits = 0;
  for (let index = MIN_BACKTEST_TRAINING; index < ordered.length; index++) {
    const training = estimateErrorRatios(ordered.slice(0, index)).sort((a, b) => a - b);
    const record = ordered[index];
    points++;
    if (record.actualHours <= record.estimateHours * quantile(training, 0.85)) hits++;
  }
  const coverageP85 = points ? Math.round((hits / points) * 100) / 100 : 0;
  return {
    points,
    coverageP85,
    calibrated: points >= MIN_BACKTEST_POINTS && Math.abs(coverageP85 - 0.85) <= CALIBRATION_TOLERANCE
  };
}

export interface BootstrapOptions {
  runs?: number;
  seed?: number;
  quantiles?: number[];
}

/** Bootstrapped total effort: each remaining estimate is scaled by a historical actual/estimate ratio. */
export function bootstrapEffortQuantiles(
  ratios: number[],
  remainingHours: number[],
  options: BootstrapOptions = {}
): Record<string, number> {
  const runs = options.runs ?? 2000;
  const random = createRandom(options.seed ?? DEFAULT_FORECAST_SEED);
  const totals: number[] = [];
  for (let run = 0; run < runs; run++) {
    totals.push(remainingHours.reduce((sum, hours) => sum + hours * ratios[Math.floor(random() * ratios.length)], 0));
  }
  totals.sort((a, b) => a - b);
  return Object.fromEntries(
    (options.quantiles ?? [0.5, 0.85]).map((q) => [String(q), roundHours(quantile(totals, q))])
  );
}

export interface ForecastOptions {
  runs?: number;
  seed?: number;
}

function dateQuantile(sortedDates: string[], runs: number, q: number): string | undefined {
  const rank = Math.max(0, Math.ceil(q * runs) - 1);
  return rank < sortedDates.length ? sortedDates[rank] : undefined;
}

/**
 * Monte Carlo completion range: remaining effort is resampled from historical estimate error and
 * re-scheduled with the same staffing. Unfinished runs count as later than every finished run.
 */
export function simulateCompletion(
  dataset: PlanningDataset,
  epicId: string,
  startDate: string,
  staffing: SkillFeasibility,
  options: ForecastOptions = {}
): CompletionForecast {
  const runs = options.runs ?? DEFAULT_FORECAST_RUNS;
  const seed = options.seed ?? DEFAULT_FORECAST_SEED;
  const history = dataset.history ?? [];
  const ratios = estimateErrorRatios(history);
  const backtest = backtestEstimateError(history);
  const base = {
    method: 'MONTE_CARLO_ESTIMATE_ERROR' as const,
    seed,
    historySampleSize: ratios.length,
    calibration: backtest.calibrated ? ('BACKTESTED' as const) : ('UNCALIBRATED' as const),
    backtest
  };
  if (ratios.length < MIN_HISTORY_RECORDS) {
    return { ...base, status: 'INSUFFICIENT_HISTORY', runs: 0, incompleteRuns: 0 };
  }
  const capacity = buildCapacityLookup(dataset, startDate);
  // Rescaling effort cannot fix missing forecasts or unstaffable work, so skip the simulation.
  if (!buildSchedule(dataset, epicId, startDate, staffing, undefined, capacity).completionDate) {
    return { ...base, status: 'NOT_SCHEDULABLE', runs: 0, incompleteRuns: 0 };
  }

  const random = createRandom(seed);
  const completions: string[] = [];
  for (let run = 0; run < runs; run++) {
    const scale = new Map<string, number>();
    const workItems = dataset.workItems.map((item) => {
      const ratio = ratios[Math.floor(random() * ratios.length)];
      scale.set(item.id, ratio);
      return { ...item, remainingHours: item.remainingHours * ratio };
    });
    const scaled: SkillFeasibility = {
      ...staffing,
      items: staffing.items.map((entry) => {
        const ratio = scale.get(entry.workItemId) ?? 1;
        return {
          ...entry,
          demandHours: entry.demandHours * ratio,
          unallocatedHours: entry.unallocatedHours * ratio,
          allocations: entry.allocations.map((part) => ({ ...part, hours: part.hours * ratio }))
        };
      })
    };
    const completion = buildSchedule(
      { ...dataset, workItems },
      epicId,
      startDate,
      scaled,
      undefined,
      capacity
    ).completionDate;
    if (completion) completions.push(completion);
  }

  completions.sort();
  const incompleteRuns = runs - completions.length;
  const p50 = dateQuantile(completions, runs, 0.5);
  const p85 = dateQuantile(completions, runs, 0.85);
  return { ...base, status: p50 ? 'OK' : 'NOT_SCHEDULABLE', runs, incompleteRuns, p50, p85 };
}
