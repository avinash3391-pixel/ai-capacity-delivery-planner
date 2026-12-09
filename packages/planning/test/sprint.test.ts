import { describe, expect, it } from 'vitest';
import { mockPlanningDataset } from '@planner/fixtures';
import { estimateSprint } from '../src/sprint.js';

describe('sprint estimation', () => {
  it('returns effort ranges and skill-aware scheduled duration for a specific sprint', () => {
    const first = estimateSprint(mockPlanningDataset, 'Sprint 42');
    const second = estimateSprint(mockPlanningDataset, 'Sprint 42');

    expect(first).toEqual(second);
    expect(first.workItemCount).toBeGreaterThan(0);
    expect(first.estimates.p25.requiredHours).toBeLessThanOrEqual(first.estimates.p50.requiredHours);
    expect(first.estimates.p50.requiredHours).toBeLessThanOrEqual(first.estimates.p75.requiredHours);
    expect(first.estimates.p50.requiredWorkingDays).toBeGreaterThan(0);
    expect(first.estimates.p50.availableCapacityHours).toBeGreaterThanOrEqual(0);
    expect(first.evidence).toHaveLength(first.workItemCount);
    expect(first.status).toMatch(/OK|INSUFFICIENT_HISTORY/);
  });

  it('rejects an unknown sprint', () => {
    expect(() => estimateSprint(mockPlanningDataset, 'Sprint 999')).toThrow('Unknown sprint');
  });
});
