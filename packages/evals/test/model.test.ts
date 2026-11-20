import { describe, expect, it } from 'vitest';
import { loadModelCases, runModelCase } from '../src/model-evals.js';

describe('model evaluation set (scripted models)', () => {
  const cases = loadModelCases();

  it('covers routing, tool use, grounding, red-team and clarity', () => {
    expect(new Set(cases.map((modelCase) => modelCase.category))).toEqual(
      new Set(['routing', 'tools', 'grounding', 'red-team', 'clarity'])
    );
  });

  it.each(cases.map((modelCase) => [modelCase.id, modelCase] as const))('%s', async (_id, modelCase) => {
    const result = await runModelCase(modelCase);
    expect(result.failures, result.response).toEqual([]);
  });
});
