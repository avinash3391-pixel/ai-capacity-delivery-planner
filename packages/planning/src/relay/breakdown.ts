/** Deterministic requirement → story breakdown. Used when no AI model is configured, and as the shape an AI model must return. */
import type { Requirement, Story } from './types.js';

export interface BreakdownStory {
  key: string;
  title: string;
  estimate: number;
  skill: string;
  dependsOn: string[];
  acceptance: string;
}

/** Curated breakdown for the flagship offline-collaboration requirement (matches the Relay reference). */
const OFFLINE_TEMPLATE: BreakdownStory[] = [
  { key: '01', title: 'Technical design', estimate: 8, skill: 'Mobile', dependsOn: [], acceptance: 'Document data flow, storage and sync contracts.' },
  { key: '02', title: 'SQLite offline storage', estimate: 24, skill: 'Mobile', dependsOn: ['01'], acceptance: 'Cache forecast records and support offline reads.' },
  { key: '03', title: 'Offline API request queue', estimate: 24, skill: 'API', dependsOn: ['01'], acceptance: 'Persist queued requests and replay them safely.' },
  { key: '04', title: 'Forecast edit & synchronization', estimate: 32, skill: 'Mobile', dependsOn: ['02', '03'], acceptance: 'Save edits locally and reconcile them after reconnect.' },
  { key: '05', title: 'Retry & conflict handling', estimate: 16, skill: 'API', dependsOn: ['03'], acceptance: 'Bound retry attempts and surface conflicts.' },
  { key: '06', title: 'Offline & reconnect indicators', estimate: 8, skill: 'Mobile', dependsOn: ['01'], acceptance: 'Show offline and reconnect states in the UI.' },
  { key: '07', title: 'Unit & integration testing', estimate: 24, skill: 'QA', dependsOn: ['04', '05', '06'], acceptance: 'Verify offline behaviour, replay and failure cases.' },
  { key: '08', title: 'QA & regression testing', estimate: 24, skill: 'QA', dependsOn: ['07'], acceptance: 'Validate end-to-end workflows on Android and iOS.' }
];

const SKILL_HINTS: [RegExp, string][] = [
  [/\b(mobile|ios|android|offline|device)\b/i, 'Mobile'],
  [/\b(report|dashboard|ui|screen|filter|portal|console)\b/i, 'React'],
  [/\b(query|sql|data|warehouse|report)\b/i, 'SQL'],
  [/\b(api|service|validation|integration|endpoint|sync)\b/i, 'API'],
  [/\b(java|spring)\b/i, 'Java']
];

/** Skills a requirement probably needs, inferred from its wording; the manager can edit every story afterwards. */
export function inferSkills(requirement: Pick<Requirement, 'title' | 'description' | 'criteria'>): string[] {
  const text = `${requirement.title} ${requirement.description} ${requirement.criteria.join(' ')}`;
  const found = SKILL_HINTS.filter(([pattern]) => pattern.test(text)).map(([, skill]) => skill);
  return [...new Set(found.length ? found : ['API'])];
}

/** A generic, dependency-ordered breakdown sized from the requirement's scope (acceptance criteria count). */
export function genericBreakdown(requirement: Requirement): BreakdownStory[] {
  const skills = inferSkills(requirement);
  const primary = skills[0] ?? 'API';
  const scale = Math.max(1, Math.min(3, requirement.criteria.length));
  const stories: BreakdownStory[] = [
    { key: '01', title: 'Technical design', estimate: 8, skill: primary, dependsOn: [], acceptance: 'Agree the approach, contracts and test strategy.' }
  ];
  let index = 2;
  for (const skill of skills) {
    stories.push({
      key: String(index).padStart(2, '0'),
      title: `${skill} implementation`,
      estimate: 12 * scale,
      skill,
      dependsOn: ['01'],
      acceptance: requirement.criteria[(index - 2) % Math.max(1, requirement.criteria.length)] ?? 'Behaviour matches the requirement.'
    });
    index += 1;
  }
  const build = stories.slice(1).map((story) => story.key);
  stories.push({
    key: String(index).padStart(2, '0'),
    title: 'Testing & regression',
    estimate: 8 * scale,
    skill: 'QA',
    dependsOn: build,
    acceptance: 'Acceptance criteria verified; regression suite passes.'
  });
  return stories;
}

export function deterministicBreakdown(requirement: Requirement): BreakdownStory[] {
  return /offline/i.test(requirement.title) ? OFFLINE_TEMPLATE : genericBreakdown(requirement);
}

/** Turns a breakdown into draft Jira stories using the next free keys in the requirement's project (e.g. MOB-201). */
export function toDraftStories(requirement: Requirement, breakdown: BreakdownStory[], existingIds: Set<string>): Story[] {
  const [project, numberText] = requirement.jira.split('-');
  const taken = [...existingIds]
    .filter((id) => id.startsWith(`${project}-`))
    .map((id) => Number(id.slice(project.length + 1).split('-')[0]))
    .filter(Number.isFinite);
  let next = Math.max(Number(numberText) || 100, ...taken) + 1;
  const ids = new Map(breakdown.map((story) => [story.key, `${project}-${next++}`]));
  const idFor = (key: string) => ids.get(key) ?? key;
  return breakdown.map((story) => {
    const id = idFor(story.key);
    const build = Math.ceil(story.estimate * 0.75);
    return {
      id,
      requirementId: requirement.id,
      title: story.title,
      estimate: story.estimate,
      skill: story.skill,
      assigneeId: null,
      dependsOn: story.dependsOn.map(idFor),
      type: 'Story',
      sprintId: null,
      imported: false,
      published: false,
      status: 'To do',
      logged: 0,
      acceptance: story.acceptance,
      description: story.acceptance,
      subtasks: [
        { id: `${id}-1`, title: `Implement ${story.title.toLowerCase()}`, effort: build, type: 'Subtask' },
        { id: `${id}-2`, title: 'Review & verify', effort: story.estimate - build, type: 'Subtask' }
      ]
    };
  });
}
