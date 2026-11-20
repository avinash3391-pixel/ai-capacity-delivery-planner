import { describe, expect, it } from 'vitest';
import { mockPlanningDataset } from '@planner/fixtures';
import { calibrationReport, MIN_CALIBRATION_PREDICTIONS, observedEpicCompletion } from '../src/calibration.js';

const prediction = (epicId: string, asOfDate: string, predictedCompletion: string, p85?: string) => ({
  epicId,
  asOfDate,
  predictedCompletion,
  p50: predictedCompletion,
  p85
});

describe('forecast calibration', () => {
  it('reports no outcomes until an epic completes', () => {
    expect(calibrationReport([prediction('E1', '2026-11-01', '2026-12-01')], []).status).toBe('NO_OUTCOMES');
  });

  it('measures error, bias and observed coverage, ignoring forecasts made after completion', () => {
    const report = calibrationReport(
      [
        prediction('E1', '2026-11-01', '2026-12-01', '2026-12-05'),
        prediction('E1', '2026-11-20', '2026-12-03', '2026-12-04'),
        prediction('E1', '2026-12-10', '2026-12-10', '2026-12-12')
      ],
      [{ epicId: 'E1', completedDate: '2026-12-04' }]
    );
    expect(report).toMatchObject({
      status: 'INSUFFICIENT_HISTORY',
      epics: 1,
      predictions: 2,
      meanAbsoluteErrorDays: 2,
      biasDays: 2,
      p50Coverage: 0,
      p85Coverage: 1
    });
    expect(report.byHorizon).toEqual([
      { horizon: '0-14 days', predictions: 1, meanAbsoluteErrorDays: 1 },
      { horizon: '15-42 days', predictions: 1, meanAbsoluteErrorDays: 3 },
      { horizon: '43+ days', predictions: 0, meanAbsoluteErrorDays: undefined }
    ]);
  });

  it('flags optimistic forecasts once enough history exists', () => {
    const late = Array.from({ length: MIN_CALIBRATION_PREDICTIONS }, (_, index) =>
      prediction(`E${index}`, '2026-10-01', '2026-11-01', '2026-11-05')
    );
    const outcomes = late.map((entry) => ({ epicId: entry.epicId, completedDate: '2026-11-15' }));
    expect(calibrationReport(late, outcomes)).toMatchObject({ status: 'OPTIMISTIC', p85Coverage: 0, biasDays: 14 });
  });
});

describe('epic completion detection', () => {
  const dataset = structuredClone(mockPlanningDataset);
  const epicId = 'EPIC-1';
  const linked = (status: 'DONE' | 'IN_PROGRESS', completedDate?: string) => ({
    ...dataset.workItems[0],
    id: `T-${status}-${completedDate ?? 'open'}`,
    type: 'TASK' as const,
    parentWorkItemId: epicId,
    status,
    completedDate
  });

  it('returns the last completion date when all linked work is done', () => {
    const done = { ...dataset, workItems: [linked('DONE', '2026-12-01'), linked('DONE', '2026-12-09')] };
    expect(observedEpicCompletion(done, epicId)).toBe('2026-12-09');
  });

  it('stays undefined while work is open, without explicit links, or when a source is degraded', () => {
    expect(
      observedEpicCompletion({ ...dataset, workItems: [linked('DONE', '2026-12-01'), linked('IN_PROGRESS')] }, epicId)
    ).toBeUndefined();
    expect(observedEpicCompletion({ ...dataset, workItems: [] }, epicId)).toBeUndefined();
    expect(
      observedEpicCompletion(
        { ...dataset, workItems: [linked('DONE', '2026-12-01')], sourceHealth: { jira: { status: 'DEGRADED' } } },
        epicId
      )
    ).toBeUndefined();
  });
});
