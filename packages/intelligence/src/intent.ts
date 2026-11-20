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

export function detectIntent(input: string, referenceDate = new Date()): AgentIntent {
  const text = input.toLowerCase();

  if (text.includes('help') || text === 'hi' || text === 'hello') return { type: 'HELP' };

  if (
    /\bwhen (?:can|could|will|would)\b[\s\S]*\bdeliver/.test(text) ||
    /\bearliest (?:delivery|release|completion) (?:date|estimate)\b/.test(text) ||
    /\bwhen (?:is|are)\b[\s\S]*\bexpected (?:delivery|release|completion)\b/.test(text)
  ) {
    return { type: 'DELIVERY_FORECAST' };
  }

  if (
    text.includes('team member') ||
    text.includes('team roster') ||
    text.includes('who is on the team') ||
    text.includes("who's on the team")
  ) {
    return { type: 'TEAM_ROSTER' };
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

  if (/\b(unassigned|not assigned|no assignee|without an assignee)\b/.test(text)) {
    return { type: 'WORK_OVERVIEW', filter: 'UNASSIGNED' };
  }

  if (/\b(bugs?|defects?)\b/.test(text)) return { type: 'WORK_OVERVIEW', filter: 'BUGS' };
  if (/\b(carry.?over|carried over|carried forward)\b/.test(text)) {
    return { type: 'WORK_OVERVIEW', filter: 'CARRY_OVER' };
  }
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

export function extractRequestedDate(input: string, referenceDate = new Date()): string | undefined {
  const isoMatch = input.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return validIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));

  const namedMatch = input.match(/\b([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/i);
  if (!namedMatch) return undefined;

  const month = monthNumbers[namedMatch[1].toLowerCase()];
  if (!month) return undefined;

  const year = namedMatch[3] ? Number(namedMatch[3]) : referenceDate.getUTCFullYear();
  return validIsoDate(year, month, Number(namedMatch[2]));
}

function validIsoDate(year: number, month: number, day: number): string | undefined {
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day)
    return undefined;

  return candidate.toISOString().slice(0, 10);
}
