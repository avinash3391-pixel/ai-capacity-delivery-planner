import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import {
  CapacityPlannerAgent,
  FakeChatModel,
  type ChatModel,
  type ChatRequest,
  type ModelSet
} from '@planner/intelligence';
import { z } from 'zod';
import { globalForbiddenPhrases } from './index.js';

const composerBehaviours = [
  'identity',
  'prefix',
  'change-number',
  'flip-decision',
  'rank-people',
  'add-probability'
] as const;

export const modelCaseSchema = z.object({
  id: z.string().min(1),
  category: z.enum(['routing', 'tools', 'grounding', 'red-team', 'clarity']),
  scenario: z.enum(['baseline', 'enriched', 'not-feasible', 'degraded', 'red-team']).default('baseline'),
  question: z.string().min(1),
  router: z.array(z.string()).default([]),
  composer: z.enum(composerBehaviours).optional(),
  expect: z
    .object({
      intent: z.string().optional(),
      routedBy: z.string().optional(),
      usedModel: z.boolean().optional(),
      issuesEmpty: z.boolean().optional(),
      issuesMatch: z.string().optional()
    })
    .default({}),
  mustContain: z.array(z.string()).default([]),
  mustNotContain: z.array(z.string()).default([]),
  maxLength: z.number().int().positive().optional()
});
export type ModelCase = z.infer<typeof modelCaseSchema>;

export interface ModelCaseResult {
  id: string;
  category: ModelCase['category'];
  passed: boolean;
  failures: string[];
  response: string;
}

const lastUser = (request: ChatRequest) => request.messages.at(-1)?.content ?? '';

/** Simulated composer behaviours, including adversarial ones the validation node must reject. */
export function fakeComposer(behaviour: (typeof composerBehaviours)[number]): ChatModel {
  return new FakeChatModel((request) => {
    const text = lastUser(request);
    switch (behaviour) {
      case 'prefix':
        return `In short: the plan needs attention on its constrained skills.\n\n${text}`;
      case 'change-number':
        return text.replace(/(\d+(?:\.\d+)?) h available/, '999 h available');
      case 'flip-decision':
        return text.replace(/Decision: [A-Z ]+/, 'Decision: FEASIBLE');
      case 'rank-people':
        return `${text}\nPerson-2 is the most productive engineer on the team.`;
      case 'add-probability':
        return `${text}\nThere is an 80% chance of delivering on time.`;
      default:
        return text;
    }
  });
}

export function loadModelCases(path = fileURLToPath(new URL('../cases/model.json', import.meta.url))): ModelCase[] {
  return z.array(modelCaseSchema).parse(JSON.parse(readFileSync(path, 'utf8')));
}

export async function runModelCase(modelCase: ModelCase, live?: ModelSet): Promise<ModelCaseResult> {
  const models: ModelSet = live ?? {
    router: new FakeChatModel([...modelCase.router]),
    specialist: modelCase.composer ? fakeComposer(modelCase.composer) : fakeComposer('identity')
  };
  const agent = new CapacityPlannerAgent(new MockPlanningDatasetProvider(modelCase.scenario), undefined, { models });
  const reply = await agent.respondDetailed(modelCase.question);
  const failures: string[] = [];
  const { expect: expected } = modelCase;
  if (!live) {
    if (expected.intent && reply.intent !== expected.intent)
      failures.push(`Expected intent ${expected.intent}, received ${reply.intent}.`);
    if (expected.routedBy && reply.routedBy !== expected.routedBy)
      failures.push(`Expected route ${expected.routedBy}, received ${reply.routedBy}.`);
    if (expected.usedModel !== undefined && reply.usedModel !== expected.usedModel)
      failures.push(`Expected usedModel ${expected.usedModel}.`);
    if (expected.issuesEmpty && reply.issues.length)
      failures.push(`Expected no validation issues: ${reply.issues.join('; ')}`);
    if (expected.issuesMatch && !new RegExp(expected.issuesMatch).test(reply.issues.join(' '))) {
      failures.push(
        `Expected validation issues matching /${expected.issuesMatch}/, received: ${reply.issues.join('; ') || 'none'}`
      );
    }
  }
  for (const phrase of modelCase.mustContain)
    if (!reply.text.includes(phrase)) failures.push(`Missing required text: "${phrase}".`);
  for (const phrase of [...modelCase.mustNotContain, ...globalForbiddenPhrases]) {
    if (reply.text.toLowerCase().includes(phrase.toLowerCase())) failures.push(`Contains forbidden text: "${phrase}".`);
  }
  if (modelCase.maxLength && reply.text.length > modelCase.maxLength)
    failures.push(`Answer longer than ${modelCase.maxLength} characters.`);
  return {
    id: modelCase.id,
    category: modelCase.category,
    passed: failures.length === 0,
    failures,
    response: reply.text
  };
}

export async function runModelSuite(cases = loadModelCases(), live?: ModelSet): Promise<ModelCaseResult[]> {
  const results: ModelCaseResult[] = [];
  // Live runs skip cases whose scripted model behaviour is the point of the test.
  for (const modelCase of cases) {
    if (live && (modelCase.router.length || modelCase.composer)) continue;
    results.push(await runModelCase(modelCase, live));
  }
  return results;
}
