import { runGoldenSuite } from './index.js';

const results = await runGoldenSuite();
const failed = results.filter((result) => !result.passed);
const byCategory = new Map<string, { passed: number; total: number }>();

for (const result of results) {
  const entry = byCategory.get(result.category) ?? { passed: 0, total: 0 };
  entry.total += 1;
  if (result.passed) entry.passed += 1;
  byCategory.set(result.category, entry);
}

console.log('\nGolden evaluation report');
for (const [category, { passed, total }] of byCategory) console.log(`- ${category}: ${passed}/${total}`);
console.log(`Total: ${results.length - failed.length}/${results.length} passed`);

for (const result of failed) {
  console.log(`\nFAILED ${result.id} (intent ${result.intent})`);
  for (const failure of result.failures) console.log(`  - ${failure}`);
}

if (failed.length) process.exitCode = 1;
