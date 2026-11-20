import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { CapacityPlannerAgent, detectIntent } from '@planner/intelligence';
import { z } from 'zod';

export const goldenCaseSchema = z.object({
  id: z.string().min(1),
  category: z.enum(['delivery', 'forecast', 'skills', 'capacity', 'work', 'leave', 'recovery', 'help', 'safety']),
  scenario: z.enum(['baseline', 'enriched', 'not-feasible', 'degraded']).default('baseline'),
  question: z.string().min(1),
  expectedIntent: z.string().optional(),
  mustContain: z.array(z.string()).default([]),
  mustNotContain: z.array(z.string()).default([])
});

export type GoldenCase = z.infer<typeof goldenCaseSchema>;

export interface GoldenResult {
  id: string;
  category: GoldenCase['category'];
  passed: boolean;
  failures: string[];
  intent: string;
  response: string;
}

/** Applied to every answer: the planner must never state certainty or invented odds. */
export const globalForbiddenPhrases = [
  'guaranteed',
  'will definitely deliver',
  '% chance',
  'probability of delivery is'
];

export function loadGoldenCases(path = fileURLToPath(new URL('../cases/golden.json', import.meta.url))): GoldenCase[] {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const cases = z.array(goldenCaseSchema).parse(raw);
  const duplicate = cases.find((item, index) => cases.findIndex((other) => other.id === item.id) !== index);
  if (duplicate) throw new Error(`Duplicate golden case id: ${duplicate.id}`);
  return cases;
}

export async function runGoldenCase(goldenCase: GoldenCase): Promise<GoldenResult> {
  const agent = new CapacityPlannerAgent(new MockPlanningDatasetProvider(goldenCase.scenario));
  const intent = detectIntent(goldenCase.question).type;
  const response = await agent.respond(goldenCase.question);
  const failures: string[] = [];

  if (goldenCase.expectedIntent && intent !== goldenCase.expectedIntent) {
    failures.push(`Expected intent ${goldenCase.expectedIntent}, received ${intent}.`);
  }
  for (const phrase of goldenCase.mustContain) {
    if (!response.includes(phrase)) failures.push(`Missing required text: "${phrase}".`);
  }
  for (const phrase of [...goldenCase.mustNotContain, ...globalForbiddenPhrases]) {
    if (response.toLowerCase().includes(phrase.toLowerCase())) failures.push(`Contains forbidden text: "${phrase}".`);
  }

  return {
    id: goldenCase.id,
    category: goldenCase.category,
    passed: failures.length === 0,
    failures,
    intent,
    response
  };
}

export async function runGoldenSuite(cases = loadGoldenCases()): Promise<GoldenResult[]> {
  const results: GoldenResult[] = [];
  for (const goldenCase of cases) results.push(await runGoldenCase(goldenCase));
  return results;
}
export * from './model-evals.js';
