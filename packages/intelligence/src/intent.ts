export type AgentIntent =
  | { type: 'DELIVERY_PLAN'; requestedTargetDate?: string }
  | { type: 'DELIVERY_FORECAST' }
  | { type: 'LEAVE_QUERY'; weeks: number }
  | { type: 'SPRINT_BANDWIDTH' }
  | { type: 'WORK_OVERVIEW'; filter: 'ALL' | 'BUGS' | 'CARRY_OVER' | 'UNASSIGNED' }
  | { type: 'SKILL_SEARCH'; skill: string }
  | { type: 'TEAM_ROSTER' }
  | { type: 'CAPACITY' }
  | { type: 'RECOMMENDATIONS' }
  | { type: 'SCENARIO'; text: string }
  | { type: 'ESTIMATE'; title: string }
  | { type: 'KNOWLEDGE'; query: string }
  | { type: 'DATA_HEALTH' }
  | { type: 'WRITE_ACTION'; action: 'PROPOSE_ASSIGNMENT' | 'ADD_JIRA_COMMENT'; workItemId: string; target: string }
  | { type: 'CLARIFY'; question: string }
  | { type: 'HELP' };

const knownSkills = ['React Native', 'Java', 'React', 'TypeScript', 'QA Automation', 'API Testing', 'Spring Boot'];
const monthNumbers: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
};
const DELIVERY_WORDS =
  /\b(deliver|delivery|ship|release|launch|complete|completion|finish|on track|feasible|deadline|target|go.?live)\b/;

export function detectIntent(input: string, referenceDate = new Date()): AgentIntent {
  const text = input.toLowerCase();

  if (/\bhelp\b/.test(text) || text === 'hi' || text === 'hello') return { type: 'HELP' };

  const assignment = input.match(/\b(?:assign|reassign)\s+([A-Z][A-Z0-9]+-\d+)\s+to\s+(.+?)[.?!]*$/i);
  if (assignment) {
    return {
      type: 'WRITE_ACTION',
      action: 'PROPOSE_ASSIGNMENT',
      workItemId: assignment[1].toUpperCase(),
      target: assignment[2].trim()
    };
  }
  const comment = input.match(
    /\b(?:comment|post a comment|add a comment)\s+(?:on\s+)?([A-Z][A-Z0-9]+-\d+)\s*[:,-]?\s+(.+)$/i
  );
  if (comment) {
    return {
      type: 'WRITE_ACTION',
      action: 'ADD_JIRA_COMMENT',
      workItemId: comment[1].toUpperCase(),
      target: comment[2].trim()
    };
  }

  if (/\bwhat if\b|\bwhat would happen if\b|\bsuppose\b|\bsimulate\b/.test(text))
    return { type: 'SCENARIO', text: input };

  if (
    /\bwhen (?:can|could|will|would)\b[\s\S]*\bdeliver/.test(text) ||
    /\bearliest (?:delivery|release|completion) (?:date|estimate)\b/.test(text) ||
    /\bwhen (?:is|are)\b[\s\S]*\bexpected (?:delivery|release|completion)\b/.test(text)
  ) {
    return { type: 'DELIVERY_FORECAST' };
  }

  const estimate =
    input.match(/\bhow long (?:would|will|might|does|should) (?:it take to )?(.+?)(?: take)?\??$/i) ??
    input.match(/\bestimate (?:the )?(?:effort |work )?(?:for |to |of )?(.+?)\??$/i);
  if (estimate) return { type: 'ESTIMATE', title: estimate[1].trim() };

  if (
    text.includes('team member') ||
    text.includes('team roster') ||
    text.includes('who is on the team') ||
    text.includes("who's on the team")
  ) {
    return { type: 'TEAM_ROSTER' };
  }

  if (
    /\b(data (?:quality|freshness|health)|how fresh|last (?:refresh|refreshed|updated|sync|synced)|data sources?|source health)\b/.test(
      text
    )
  ) {
    return { type: 'DATA_HEALTH' };
  }

  if (
    /\b(policy|policies|guideline|guidelines|procedure|runbook|documentation|adr|wiki|confluence|sharepoint|according to)\b/.test(
      text
    )
  ) {
    return { type: 'KNOWLEDGE', query: input };
  }

  if (/\b(leave|vacation|holiday|time off|absence|absent|out of office)\b/.test(text)) {
    const weeksMatch = text.match(/\bnext\s+(\d+)\s+weeks?\b/);
    return { type: 'LEAVE_QUERY', weeks: weeksMatch ? Number(weeksMatch[1]) : 2 };
  }

  if (
    /\b(bandwidth|sprint capacity)\b/.test(text) ||
    (/\bcapacity\b/.test(text) && /\b(sprint|iteration)\b/.test(text))
  ) {
    return { type: 'SPRINT_BANDWIDTH' };
  }

  if (/\b(unassigned|not assigned|no assignee|without an assignee)\b/.test(text))
    return { type: 'WORK_OVERVIEW', filter: 'UNASSIGNED' };
  if (/\b(bugs?|defects?)\b/.test(text)) return { type: 'WORK_OVERVIEW', filter: 'BUGS' };
  if (/\b(carry.?over|carried over|carried forward)\b/.test(text))
    return { type: 'WORK_OVERVIEW', filter: 'CARRY_OVER' };
  if (
    /\bworking on what\b/.test(text) ||
    /\bwhat (?:is|are) (?:everyone|the team|people) working on\b/.test(text) ||
    /\bassigned work\b/.test(text) ||
    /\bwork overview\b/.test(text) ||
    /\bcurrent sprint\b/.test(text)
  ) {
    return { type: 'WORK_OVERVIEW', filter: 'ALL' };
  }

  if (
    text.includes('skill') ||
    text.includes('experience') ||
    text.includes('expert') ||
    text.includes('anyone') ||
    text.includes('who has')
  ) {
    const skill = knownSkills.find((s) => text.includes(s.toLowerCase())) ?? '';
    return { type: 'SKILL_SEARCH', skill };
  }

  if (text.includes('capacity') || text.includes('available hours')) return { type: 'CAPACITY' };

  if (
    text.includes('recommend') ||
    text.includes('recovery') ||
    text.includes('best plan') ||
    text.includes('optimi')
  ) {
    return { type: 'RECOMMENDATIONS' };
  }

  const requestedTargetDate = extractRequestedDate(input, referenceDate);
  return requestedTargetDate ? { type: 'DELIVERY_PLAN', requestedTargetDate } : { type: 'DELIVERY_PLAN' };
}

/** LOW when the only match is the delivery-plan default without delivery language or a date. */
export function routeConfidence(input: string, intent: AgentIntent): 'HIGH' | 'LOW' {
  if (intent.type !== 'DELIVERY_PLAN') return 'HIGH';
  return intent.requestedTargetDate || DELIVERY_WORDS.test(input.toLowerCase()) ? 'HIGH' : 'LOW';
}

export function extractRequestedDate(input: string, referenceDate = new Date()): string | undefined {
  return extractDates(input, referenceDate)[0];
}

/** All explicit dates in order of appearance (ISO or month-day, year defaults to the reference year). */
export function extractDates(input: string, referenceDate = new Date()): string[] {
  const dates: { index: number; value: string }[] = [];
  for (const match of input.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const value = validIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (value) dates.push({ index: match.index, value });
  }
  for (const match of input.matchAll(/\b([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/gi)) {
    const month = monthNumbers[match[1].toLowerCase()];
    if (!month) continue;
    const year = match[3] ? Number(match[3]) : referenceDate.getUTCFullYear();
    const value = validIsoDate(year, month, Number(match[2]));
    if (value) dates.push({ index: match.index, value });
  }
  return dates.sort((a, b) => a.index - b.index).map((entry) => entry.value);
}

function validIsoDate(year: number, month: number, day: number): string | undefined {
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day)
    return undefined;
  return candidate.toISOString().slice(0, 10);
}
