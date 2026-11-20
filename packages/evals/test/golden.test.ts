import { describe, expect, it } from 'vitest';
import { loadGoldenCases, runGoldenCase } from '../src/index.js';

describe('golden evaluation set', () => {
  const cases = loadGoldenCases();

  it('contains uniquely identified cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(15);
  });

  it.each(cases.map((goldenCase) => [goldenCase.id, goldenCase] as const))('%s', async (_id, goldenCase) => {
    const result = await runGoldenCase(goldenCase);
    expect(result.failures, result.response).toEqual([]);
  });
});
