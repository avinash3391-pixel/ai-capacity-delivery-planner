import type { PlanningDataset } from '@planner/domain';
import { isOpenWork } from './capacity.js';

/** One recorded forecast for an epic (see the learning store). */
export interface PredictionPoint {
  epicId: string;
  asOfDate: string;
  predictedCompletion?: string;
  p50?: string;
  p85?: string;
}

export interface CompletionOutcome {
  epicId: string;
  completedDate: string;
}

export type CalibrationStatus =
  'NO_OUTCOMES' | 'INSUFFICIENT_HISTORY' | 'WELL_CALIBRATED' | 'OPTIMISTIC' | 'PESSIMISTIC';

export interface CalibrationReport {
  status: CalibrationStatus;
  epics: number;
  predictions: number;
  minimumPredictions: number;
  /** Mean of |actual - predicted| in calendar days. */
  meanAbsoluteErrorDays?: number;
  /** Mean of (actual - predicted); positive means work finished later than forecast. */
  biasDays?: number;
  /** Observed share of past forecasts that finished on or before the typical (P50) date. */
  p50Coverage?: number;
  /** Observed share of past forecasts that finished on or before the cautious (P85) date. */
  p85Coverage?: number;
  byHorizon: {
    horizon: '0-14 days' | '15-42 days' | '43+ days';
    predictions: number;
    meanAbsoluteErrorDays?: number;
  }[];
}

export const MIN_CALIBRATION_PREDICTIONS = 10;

const dayMs = 86_400_000;
const days = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs);
const mean = (values: number[]) =>
  values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : undefined;
const share = (hits: number, total: number) => (total ? Math.round((hits / total) * 100) / 100 : undefined);

/**
 * Compares recorded forecasts with observed completions. Only forecasts made on or before the completion count.
 * Coverage figures are observed historical frequencies, not promises about future work.
 */
export function calibrationReport(predictions: PredictionPoint[], outcomes: CompletionOutcome[]): CalibrationReport {
  const completed = new Map(outcomes.map((outcome) => [outcome.epicId, outcome.completedDate]));
  const evaluated = predictions.flatMap((prediction) => {
    const actual = completed.get(prediction.epicId);
    if (!actual || !prediction.predictedCompletion || prediction.asOfDate > actual) return [];
    return [
      {
        ...prediction,
        actual,
        error: days(prediction.predictedCompletion, actual),
        horizon: days(prediction.asOfDate, actual)
      }
    ];
  });
  const withP50 = evaluated.filter((entry) => entry.p50);
  const withP85 = evaluated.filter((entry) => entry.p85);
  const report: CalibrationReport = {
    status: 'NO_OUTCOMES',
    epics: new Set(evaluated.map((entry) => entry.epicId)).size,
    predictions: evaluated.length,
    minimumPredictions: MIN_CALIBRATION_PREDICTIONS,
    meanAbsoluteErrorDays: mean(evaluated.map((entry) => Math.abs(entry.error))),
    biasDays: mean(evaluated.map((entry) => entry.error)),
    p50Coverage: share(withP50.filter((entry) => entry.actual <= (entry.p50 ?? '')).length, withP50.length),
    p85Coverage: share(withP85.filter((entry) => entry.actual <= (entry.p85 ?? '')).length, withP85.length),
    byHorizon: (
      [
        ['0-14 days', 0, 14],
        ['15-42 days', 15, 42],
        ['43+ days', 43, Number.POSITIVE_INFINITY]
      ] as const
    ).map(([horizon, from, to]) => {
      const bucket = evaluated.filter((entry) => entry.horizon >= from && entry.horizon <= to);
      return {
        horizon,
        predictions: bucket.length,
        meanAbsoluteErrorDays: mean(bucket.map((entry) => Math.abs(entry.error)))
      };
    })
  };
  if (!evaluated.length) return report;
  if (evaluated.length < MIN_CALIBRATION_PREDICTIONS) return { ...report, status: 'INSUFFICIENT_HISTORY' };
  const bias = report.biasDays ?? 0;
  const coverage = report.p85Coverage;
  const optimistic = coverage !== undefined ? coverage < 0.75 : bias > 3;
  const pessimistic = coverage !== undefined ? coverage > 0.95 && bias < -2 : bias < -3;
  return { ...report, status: optimistic ? 'OPTIMISTIC' : pessimistic ? 'PESSIMISTIC' : 'WELL_CALIBRATED' };
}

/**
 * The date an epic finished, or undefined while any linked work is open. Requires explicit parent links and healthy
 * sources so missing or degraded data is never mistaken for completion.
 */
export function observedEpicCompletion(dataset: PlanningDataset, epicId: string): string | undefined {
  if (Object.values(dataset.sourceHealth ?? {}).some((health) => health.status !== 'OK')) return undefined;
  const linked = dataset.workItems.filter((item) => item.parentWorkItemId === epicId && !item.deferredTo);
  const done = linked.filter((item) => item.status === 'DONE');
  if (!done.length || linked.some(isOpenWork)) return undefined;
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const dates = done.map((item) => item.completedDate).filter((date): date is string => Boolean(date));
  return epic?.completedDate ?? (dates.length ? dates.sort().at(-1) : dataset.asOfDate);
}
