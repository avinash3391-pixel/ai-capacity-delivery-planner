import { createModelSet } from '@planner/intelligence';
import { loadConfig } from '@planner/platform';
import { runGoldenSuite } from './index.js';
import { runModelSuite, type ModelCaseResult } from './model-evals.js';

function report(title: string, results: { id: string; category: string; passed: boolean; failures: string[] }[]) {
  const byCategory = new Map<string, { passed: number; total: number }>();
  for (const result of results) {
    const entry = byCategory.get(result.category) ?? { passed: 0, total: 0 };
    entry.total += 1;
    if (result.passed) entry.passed += 1;
    byCategory.set(result.category, entry);
  }
  const failed = results.filter((result) => !result.passed);
  console.log(`\n${title}`);
  for (const [category, { passed, total }] of byCategory) console.log(`- ${category}: ${passed}/${total}`);
  console.log(`Total: ${results.length - failed.length}/${results.length} passed`);
  for (const result of failed) {
    console.log(`\nFAILED ${result.id}`);
    for (const failure of result.failures) console.log(`  - ${failure}`);
  }
  return failed.length;
}

let failures = report('Golden evaluation report', await runGoldenSuite());
failures += report('Model evaluation report (scripted models)', await runModelSuite());

// `npm run eval -- --live` compares the configured models (EVAL_MODELS=a,b overrides the specialist model).
if (process.argv.includes('--live')) {
  const config = loadConfig();
  if (!config.llm) {
    console.log('\nLive evaluation skipped: LLM_ENABLED and model settings are not configured.');
  } else {
    const models = process.env.EVAL_MODELS?.split(',')
      .map((name) => name.trim())
      .filter(Boolean) ?? [config.llm.specialistModel];
    for (const model of models) {
      const set = createModelSet({
        ...config.llm,
        specialistModel: model,
        routerModel: config.llm.routerModel ?? model
      });
      const results: ModelCaseResult[] = set ? await runModelSuite(undefined, set) : [];
      failures += report(`Live model evaluation: ${model}`, results);
    }
  }
}

if (failures) process.exitCode = 1;
