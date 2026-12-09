export interface PlanningValuesRequest {
  planningStartDate?: string;
  planningEndDate?: string;
  hoursPerWorkday?: number;
  workdaysPerWeek?: number;
  targetWorkItemId?: string;
  targetDate?: string;
  currentSprintName?: string;
}

/** A manager edit as typed in chat; people are resolved against the roster before anything is saved. */
export type ManagerEditRequest =
  | { action: 'APPLY' }
  | { action: 'UNDO' }
  | { action: 'INCLUDE_MEMBER' | 'EXCLUDE_MEMBER' | 'REVERT_MEMBER'; person?: string }
  | { action: 'SAVE_LEAVE'; person?: string; startDate?: string; endDate?: string; hoursPerDay?: number }
  | { action: 'REVOKE_LEAVE'; person?: string; date?: string }
  | { action: 'SAVE_PLANNING'; values: PlanningValuesRequest }
  | { action: 'REVERT_PLANNING' };

export type AgentIntent =
  | { type: 'DELIVERY_PLAN'; requestedTargetDate?: string }
  | { type: 'DELIVERY_FORECAST' }
  | { type: 'LEAVE_QUERY'; weeks: number }
  | { type: 'SPRINT_BANDWIDTH' }
  | {
      type: 'WORK_OVERVIEW';
      filter: 'ALL' | 'OPEN' | 'BUGS' | 'CARRY_OVER' | 'UNASSIGNED';
      epicId?: string;
      version?: string;
      statusName?: string;
    }
  | { type: 'SKILL_SEARCH'; skill: string }
  | { type: 'TEAM_ROSTER' }
  | { type: 'CAPACITY' }
  | { type: 'RECOMMENDATIONS' }
  | { type: 'SCENARIO'; text: string }
  | { type: 'ESTIMATE'; title: string }
  | { type: 'KNOWLEDGE'; query: string }
  | { type: 'DATA_HEALTH' }
  | { type: 'WRITE_ACTION'; action: 'PROPOSE_ASSIGNMENT' | 'ADD_JIRA_COMMENT'; workItemId: string; target: string }
  | { type: 'MANAGER_EDIT'; request: ManagerEditRequest }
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

  const edit = detectManagerEdit(input, referenceDate);
  if (edit) return { type: 'MANAGER_EDIT', request: edit };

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
    text.includes("who's on the team") ||
    (/\b(show|list|display|view)\b/.test(text) &&
      /\b(my|our|the) team\b/.test(text) &&
      !/\b(bandwidth|capacity)\b/.test(text))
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

  const issueKey = input.match(/\b([A-Z][A-Z0-9]+-\d+)\b/)?.[1]?.toUpperCase();
  const epicId = /\b(epic|parent|under|belongs? to)\b/i.test(input) ? issueKey : undefined;
  const version = input.match(/\b(?:fix[ -]?version|version|release)\s+(?:for\s+)?["']?([A-Za-z0-9][A-Za-z0-9._-]*)/i)?.[1];
  const statusName = /\bpre[ -]?qa\b|\bready for qa\b|\bawaiting qa\b/i.test(input) ? 'Pre-QA' : undefined;
  if (/\b(?:under|for|in)\s+(?:(?:a|the)\s+)?(?:specific\s+)?epic\b/i.test(input) && !epicId) {
    return { type: 'CLARIFY', question: 'Which epic do you mean? Provide its Jira key, for example PDS-117632.' };
  }
  if (/\b(?:for|in)\s+(?:(?:a|the)\s+)?(?:specific\s+)?version\b/i.test(input) && !version) {
    return { type: 'CLARIFY', question: 'Which Jira version or release should I filter by?' };
  }
  const jiraFilters = { epicId, version, statusName };
  if (/\b(unassigned|not assigned|no assignee|without an assignee)\b/.test(text))
    return { type: 'WORK_OVERVIEW', filter: 'UNASSIGNED', ...jiraFilters };
  if (/\b(bugs?|defects?)\b/.test(text))
    return { type: 'WORK_OVERVIEW', filter: 'BUGS', ...jiraFilters };
  if (/\b(carry.?over|carried over|carried forward)\b/.test(text))
    return { type: 'WORK_OVERVIEW', filter: 'CARRY_OVER', ...jiraFilters };
  if (statusName)
    return { type: 'WORK_OVERVIEW', filter: 'OPEN', ...jiraFilters };
  if (/\bopen\b[\s\S]*\b(jira|jiras|issues?|tickets?)\b|\b(show|list)\b[\s\S]*\bjira\b/.test(text))
    return { type: 'WORK_OVERVIEW', filter: 'OPEN', ...jiraFilters };
  if (
    /\bworking on what\b/.test(text) ||
    /\bwhat (?:is|are) (?:everyone|the team|people) working on\b/.test(text) ||
    /\bassigned work\b/.test(text) ||
    /\bwork overview\b/.test(text) ||
    /\bcurrent sprint\b/.test(text)
  ) {
    return { type: 'WORK_OVERVIEW', filter: 'ALL', ...jiraFilters };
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

const LEAVE_NOUNS = /\b(?:leave|vacation|holiday|time off|pto|absence|out of office|sick)\b/i;
const TEAM_TARGET = String.raw`(?:my|our|the|this)\s+(?:planning\s+)?(?:team|plan|roster)\b`;

function cleanPerson(value?: string): string | undefined {
  const cleaned = value
    ?.replace(/^(?:(?:a|an|the|new|another)\s+)*(?:(?:team\s+)?member|engineer|developer|person)\b\s*/i, '')
    .replace(/['’]s$/i, '')
    .replace(/[.!?,;:]+$/, '')
    .trim();
  return cleaned && !/^[A-Z][A-Z0-9]+-\d+$/.test(cleaned) ? cleaned : undefined;
}

/**
 * Explicit manager commands only; questions and what-if wording never change data.
 * Everything returned here is resolved and validated again before it is saved.
 */
export function detectManagerEdit(input: string, referenceDate = new Date()): ManagerEditRequest | undefined {
  const command = input
    .trim()
    .replace(/^(?:please\s+|(?:can|could|would)\s+you\s+(?:please\s+)?)/i, '')
    .replace(/[?.!\s]+$/, '');
  if (/^undo(?:\s+(?:that|it|this|the last change|my last change|last change))?$/i.test(command)) return { action: 'UNDO' };
  if (/^(?:who|what|when|where|which|why|how|is|are|was|were|do|does|did|will|should|show|list|display|view|tell|give)\b/i.test(command))
    return undefined;

  if (/^(?:revert|reset|restore|undo)\s+(?:the\s+|my\s+|all\s+)?(?:manager\s+)?planning(?:\s+(?:settings|inputs|values|dates|changes))?$/i.test(command))
    return { action: 'REVERT_PLANNING' };
  const revertMember = command.match(/^(?:revert|reset|undo)\s+(?:the\s+)?(?:team\s+)?(?:membership|roster)(?:\s+change)?(?:\s+(?:for|of)\s+(.+))?$/i);
  if (revertMember) return { action: 'REVERT_MEMBER', person: cleanPerson(revertMember[1]) };

  if (/^(?:cancel|revoke|remove|delete|withdraw|clear)\b/i.test(command) && LEAVE_NOUNS.test(command)) {
    const person =
      command.match(/^\w+\s+(?:the\s+)?(.+?)(?:['’]s?)?\s+(?:leave|vacation|holiday|time off|pto|absence)\b/i)?.[1] ??
      command.match(/\b(?:leave|vacation|holiday|time off|pto|absence)\s+(?:for|of)\s+(.+?)(?=\s+(?:on|from|between|starting)\b|$)/i)?.[1];
    return { action: 'REVOKE_LEAVE', person: cleanPerson(person), date: extractDates(command, referenceDate)[0] };
  }

  const dates = extractDates(command, referenceDate);
  const statement = command.match(
    /^(.+?)\s+(?:is|will be|was|has been|is going to be)\s+(?:on\s+)?(?:leave|vacation|holiday|pto|off|out of office|out|absent|sick|unavailable)\b/i
  );
  const leaveCommand = /^(?:add|record|log|mark|enter|book|put|register|note)\b/i.test(command) && LEAVE_NOUNS.test(command);
  if ((statement && (dates.length || LEAVE_NOUNS.test(command))) || leaveCommand) {
    const person = statement
      ? statement[1]
      : (command.match(/\b(?:for|of)\s+(.+?)(?=\s+(?:on|from|between|starting|next|this|for\s+\d)\b|$)/i)?.[1] ??
        command.match(/^(?:mark|put)\s+(.+?)\s+(?:as\s+)?(?:on\s+)?(?:leave|vacation|pto|off|out of office)\b/i)?.[1]);
    const hours = command.match(/\b(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b/i)?.[1];
    return {
      action: 'SAVE_LEAVE',
      person: cleanPerson(person),
      startDate: dates[0],
      endDate: dates[1] ?? dates[0],
      hoursPerDay: hours ? Number(hours) : undefined
    };
  }

  const include = command.match(new RegExp(`^(?:add|include|bring|put)\\s+(.+?)\\s+(?:to|into|in|on)\\s+${TEAM_TARGET}`, 'i'));
  if (include) return { action: 'INCLUDE_MEMBER', person: cleanPerson(include[1]) };
  if (/^(?:add|include)\s+(?:a\s+|another\s+)?(?:new\s+)?(?:team\s+)?member\b/i.test(command)) return { action: 'INCLUDE_MEMBER' };
  const exclude = command.match(new RegExp(`^(?:remove|exclude|drop|take)\\s+(.+?)\\s+(?:from|off|out of)\\s+${TEAM_TARGET}`, 'i'));
  if (exclude) return { action: 'EXCLUDE_MEMBER', person: cleanPerson(exclude[1]) };
  if (/^(?:remove|exclude)\s+(?:a\s+)?(?:team\s+)?member\b/i.test(command)) return { action: 'EXCLUDE_MEMBER' };

  if (/^(?:edit|change|update|open)\s+(?:the\s+|my\s+)?planning\s+(?:settings|inputs|values|dates)$/i.test(command))
    return { action: 'SAVE_PLANNING', values: {} };
  if (!/^(?:set|change|update|make|move|switch|use)\b/i.test(command)) return undefined;
  const values: PlanningValuesRequest = {};
  const hours = command.match(/\b(?:hours?\s*(?:per|a|\/)\s*(?:work\s*)?day|working hours|workday hours)\b\D*?(\d+(?:\.\d+)?)/i)?.[1];
  if (hours) values.hoursPerWorkday = Number(hours);
  const days = command.match(/\b(?:work(?:ing)?\s*days?|days)\s*(?:per|a|\/)\s*week\b\D*?(\d)\b/i)?.[1];
  if (days) values.workdaysPerWeek = Number(days);
  if (/\b(?:planning|development|dev)\s+(?:window|period|dates|range)\b/i.test(command)) {
    values.planningStartDate = dates[0];
    values.planningEndDate = dates[1];
  } else if (/\b(?:planning|development|dev)\s+start\b|\bstart date\b/i.test(command)) values.planningStartDate = dates[0];
  else if (/\b(?:planning|development|dev)\s+end\b|\bend date\b/i.test(command)) values.planningEndDate = dates[0];
  else if (/\btarget(?:\s+date)?\b|\bdeadline\b|\bdue date\b/i.test(command) && dates.length) {
    values.targetDate = dates.at(-1);
    values.targetWorkItemId = command.match(/\b([A-Z][A-Z0-9]+-\d+)\b/)?.[1];
  }
  const sprint =
    command.match(/\b(?:current|active)\s+sprint\s+(?:to|as|=)\s+(.+)$/i)?.[1] ??
    command.match(/^(?:use|switch to)\s+(.+?)\s+as\s+(?:the\s+)?(?:current|active)\s+sprint$/i)?.[1];
  if (sprint) values.currentSprintName = sprint.trim();
  const supplied = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  return Object.keys(supplied).length ? { action: 'SAVE_PLANNING', values: supplied } : undefined;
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
