import { createHash } from 'node:crypto';
import type { PlanningDataset } from '@planner/domain';

/** Bump when engine output changes for the same input, so cached plans are recomputed. */
export const ENGINE_VERSION = '2.1.0';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonicalize(entry)])
    );
  }
  return value;
}

/** Content hash that ignores key order and refresh timestamps, so unchanged source data maps to one snapshot. */
export function datasetHash(dataset: PlanningDataset): string {
  const { sourceTimestamps: _timestamps, ...content } = dataset;
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(content)))
    .digest('hex');
}

export function planCacheKey(teamId: string, inputHash: string, epicId: string, targetDate?: string): string {
  return ['plan', ENGINE_VERSION, teamId, inputHash, epicId, targetDate ?? 'configured'].join(':');
}
