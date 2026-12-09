/** Deterministic Relay scheduling engine. No I/O, no clock, no randomness: the caller supplies asOf and the calendar. */
import {
  STORY_STATUSES,
  type Calendar,
  type ForecastStatus,
  type LeaveRange,
  type Member,
  type MemberLoad,
  type RequirementForecast,
  type ScheduledStory,
  type ScheduleOutput,
  type ScheduleReason,
  type Slot,
  type Sprint,
  type StartDriver,
  type Story,
  type StoryResult,
  type StoryStatus,
  type Weekday,
  type Workspace
} from './types.js';
import {
  capacity as sharedCapacity,
  DEFAULT_WORKING_WEEKDAYS,
  isoWeekday,
  isWorkingDay,
  productiveHours
} from './capacity.js';

const clone = <T>(value: T): T => structuredClone(value);
const sum = <T>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);
const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2 } as const;

export class RelayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RelayError';
  }
}

// ---------- Calendar ----------

const addDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export function workingDates(
  start: string,
  end: string,
  holidays: string[] = [],
  weekdays: Weekday[] = DEFAULT_WORKING_WEEKDAYS
): string[] {
  const out: string[] = [];
  const off = new Set(holidays);
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (weekdays.includes(isoWeekday(day)) && !off.has(day)) out.push(day);
  }
  return out;
}

export function sprints(calendar: Calendar): Sprint[] {
  return calendar.sprints.map((sprint) => ({
    ...sprint,
    days: workingDates(sprint.start, sprint.end, calendar.holidays, calendar.workingWeekdays)
  }));
}

/** Every weekday any team or person in this workspace may work; holidays are applied per person by capacity(). */
function scheduleWeekdays(calendar: Calendar, ws?: Pick<Workspace, 'calendar' | 'members'>): Set<Weekday> {
  const days = new Set<Weekday>(calendar.workingWeekdays ?? DEFAULT_WORKING_WEEKDAYS);
  for (const day of ws?.calendar?.workingWeekdays ?? []) days.add(day);
  for (const member of ws?.members ?? []) for (const day of member.weekdays ?? []) days.add(day);
  return days;
}

/** The scheduling timeline: dates in the sprints (plus overflow) on which anyone in the workspace could work. */
export function calendarDays(
  calendar: Calendar,
  ws?: Pick<Workspace, 'calendar' | 'members'>
): { date: string; sprint: number | null }[] {
  const weekdays = scheduleWeekdays(calendar, ws);
  const inRange = (start: string, end: string) => {
    const out: string[] = [];
    for (let day = start; day <= end; day = addDays(day, 1)) if (weekdays.has(isoWeekday(day))) out.push(day);
    return out;
  };
  const days = calendar.sprints.flatMap((sprint) =>
    inRange(sprint.start, sprint.end).map((date) => ({ date, sprint: sprint.id as number | null }))
  );
  const overflow = calendar.overflowDays ?? 0;
  const last = calendar.sprints[calendar.sprints.length - 1];
  if (overflow > 0 && last) {
    const extra = inRange(addDays(last.end, 1), addDays(last.end, overflow * 2 + 7)).slice(0, overflow);
    days.push(...extra.map((date) => ({ date, sprint: null })));
  }
  return days;
}

export const sprintById = (calendar: Calendar, id: number | null | undefined) =>
  sprints(calendar).find((sprint) => sprint.id === id);

export const onLeave = (leave: LeaveRange[] | undefined, date: string) =>
  (leave ?? []).some((range) => date >= range.start && date <= range.end);

// ---------- Capacity ----------

/** Productive hours per working day after the support reserve, to the nearest half hour. */
export const dailyHours = (member: Member, reserve: number) => productiveHours(member, { reserve });

export const remaining = (story: Story) =>
  story.status === 'Closed' ? 0 : Math.max(0, story.remaining ?? story.estimate);

const isDraft = (story: Story) => !story.imported && !story.published;

// ---------- Scheduler ----------

export interface ScheduleOptions {
  /** Let the engine choose owners for draft stories that the manager has not fixed by hand. */
  optimize?: boolean;
}

export function schedule(ws: Workspace, calendar: Calendar, options: ScheduleOptions = {}): ScheduleOutput {
  const days = calendarDays(calendar, ws);
  const firstSprint = calendar.sprints[0]?.id ?? 0;
  const free: Record<string, number[]> = Object.fromEntries(
    ws.members.map((member) => [member.id, days.map((day) => sharedCapacity(calendar, ws, member, day.date))])
  );
  const priorityOf = (story: Story) =>
    PRIORITY_RANK[ws.requirements.find((req) => req.id === story.requirementId)?.priority ?? 'P3'];
  const optimizable = (story: Story) => Boolean(options.optimize) && isDraft(story) && !story.manual;
  const pending = ws.stories
    .filter(
      (story) =>
        story.status === 'Closed' ||
        (story.sprintId !== null && story.sprintId !== undefined) ||
        (options.optimize && isDraft(story))
    )
    .slice()
    .sort(
      (a, b) => Number(!isDraft(b)) - Number(!isDraft(a)) || priorityOf(a) - priorityOf(b) || a.id.localeCompare(b.id)
    );
  const result: Record<string, StoryResult> = {};
  const issues: { id: string; reason: ScheduleReason }[] = [];
  const fail = (id: string, reason: ScheduleReason) => {
    result[id] = { ok: false, reason };
    issues.push({ id, reason });
  };
  const indexOnOrAfter = (date: string) => {
    const index = days.findIndex((day) => day.date >= date);
    return index < 0 ? days.length : index;
  };
  const tryFit = (story: Story, memberId: string, start: number) => {
    let need = remaining(story);
    const slots: Slot[] = [];
    const row = free[memberId] ?? [];
    for (let i = start; i < days.length && need > 0; i += 1) {
      const hours = Math.min(need, row[i] ?? 0);
      if (hours > 0) {
        slots.push({ i, h: hours });
        need -= hours;
      }
    }
    return need > 0 || slots.length === 0 ? null : { start: slots[0].i, end: slots[slots.length - 1].i, slots };
  };

  while (pending.length) {
    const index = pending.findIndex((story) =>
      story.dependsOn.every((dep) => result[dep] || !pending.some((other) => other.id === dep))
    );
    if (index < 0) {
      for (const story of pending) fail(story.id, 'Circular dependency');
      break;
    }
    const story = pending.splice(index, 1)[0];
    if (story.status === 'Closed') {
      result[story.id] = {
        ok: true,
        closed: true,
        person: story.assigneeId,
        start: -1,
        end: -1,
        slots: [],
        startDate: null,
        endDate: story.closedOn ?? ws.asOf,
        startSprint: story.sprintId,
        endSprint: story.sprintId
      };
      continue;
    }
    if (story.status === 'Blocked' && !story.readyOn) {
      fail(story.id, 'Unresolved blocker');
      continue;
    }
    if (story.dependsOn.some((dep) => !result[dep] || !result[dep].ok)) {
      fail(story.id, 'Unscheduled dependency');
      continue;
    }
    if (!Number.isFinite(story.estimate) || story.estimate <= 0 || remaining(story) <= 0) {
      fail(story.id, 'Missing estimate');
      continue;
    }
    const sprintStart = Math.max(
      0,
      days.findIndex((day) => day.sprint === (story.sprintId ?? firstSprint))
    );
    const snapshot = indexOnOrAfter(ws.asOf);
    const ready = story.readyOn ? indexOnOrAfter(story.readyOn) : 0;
    let depIndex = -1;
    let depStory: { id: string; finish: string } | undefined;
    for (const dep of story.dependsOn) {
      const done = result[dep] as ScheduledStory;
      const next = done.closed ? indexOnOrAfter(done.endDate) : done.end + 1;
      if (next > depIndex) {
        depIndex = next;
        depStory = { id: dep, finish: done.endDate };
      }
    }
    const earliest = Math.max(sprintStart, depIndex, snapshot, ready);
    const candidates = ws.members.filter(
      (member) =>
        member.skills.includes(story.skill) &&
        (optimizable(story) || !story.assigneeId || member.id === story.assigneeId)
    );
    let best: ({ person: string } & NonNullable<ReturnType<typeof tryFit>>) | null = null;
    for (const member of candidates) {
      const fit = tryFit(story, member.id, earliest);
      if (fit && (!best || fit.end < best.end || (fit.end === best.end && fit.start < best.start))) {
        best = { ...fit, person: member.id };
      }
    }
    if (!best) {
      fail(story.id, candidates.length ? 'Insufficient capacity' : 'No qualified assignee');
      continue;
    }
    for (const slot of best.slots) free[best.person][slot.i] -= slot.h;
    let driver: StartDriver;
    if (best.start > earliest)
      driver = { kind: 'capacity', busyUntil: days[best.start - 1]?.date ?? days[earliest].date };
    else if (earliest === depIndex && depStory)
      driver = { kind: 'dependency', storyId: depStory.id, finish: depStory.finish };
    else if (earliest === ready && story.readyOn) driver = { kind: 'blocker', readyOn: story.readyOn };
    else if (earliest === snapshot && snapshot > sprintStart) driver = { kind: 'snapshot' };
    else driver = { kind: 'sprint-start', sprintId: story.sprintId ?? firstSprint };
    result[story.id] = {
      ok: true,
      person: best.person,
      start: best.start,
      end: best.end,
      slots: best.slots,
      startDate: days[best.start].date,
      endDate: days[best.end].date,
      startSprint: days[best.start].sprint,
      endSprint: days[best.end].sprint,
      driver
    };
  }

  const utilization: Record<number, MemberLoad[]> = {};
  for (const sprint of calendar.sprints) {
    utilization[sprint.id] = ws.members.map((member) => {
      let cap = 0;
      let used = 0;
      days.forEach((day, i) => {
        if (day.sprint !== sprint.id) return;
        const c = sharedCapacity(calendar, ws, member, day.date);
        cap += c;
        used += c - (free[member.id]?.[i] ?? 0);
      });
      return { id: member.id, cap, used };
    });
  }
  const forecasts: RequirementForecast[] = ws.requirements.map((req) => {
    const stories = ws.stories.filter((story) => story.requirementId === req.id);
    const scheduled = stories.map((story) => result[story.id]);
    const complete = stories.length > 0 && scheduled.every((entry) => entry?.ok);
    const end = complete
      ? ((scheduled as ScheduledStory[])
          .map((entry) => entry.endDate)
          .sort()
          .at(-1) ?? null)
      : null;
    const status: ForecastStatus = !stories.length
      ? 'Not planned'
      : !complete
        ? 'Needs planning'
        : end && end > req.target
          ? 'At risk'
          : 'On track';
    return {
      id: req.id,
      effort: sum(stories, (story) => story.estimate),
      end,
      status,
      count: stories.length,
      closed: stories.filter((story) => story.status === 'Closed').length,
      remaining: sum(stories, remaining)
    };
  });
  return { result, issues, utilization, forecasts, days };
}

export function sprintTotals(ws: Workspace, out: ScheduleOutput, sprintId: number) {
  const loads = out.utilization[sprintId] ?? [];
  return { cap: sum(loads, (load) => load.cap), used: sum(loads, (load) => load.used) };
}

// ---------- Planning actions ----------

const firstOpenSprint = (ws: Workspace, calendar: Calendar) =>
  sprints(calendar).find((sprint) => sprint.end >= ws.asOf)?.id ?? calendar.sprints[0]?.id ?? null;

export interface AutoPlanOptions {
  /** Recovery: re-plan every draft from its requirement's start sprint. */
  recovery?: boolean;
  /** Also re-plan drafts the manager allocated by hand. Off by default so manual decisions survive. */
  includeManual?: boolean;
}

/** Allocates draft stories to qualified engineers. Imported Jira work keeps its owner and sprint. */
export function autoPlan(ws: Workspace, calendar: Calendar, options: AutoPlanOptions = {}): Workspace {
  const next = clone(ws);
  const startFor = (requirementId: string) =>
    next.requirements.find((req) => req.id === requirementId)?.startSprint ?? firstOpenSprint(next, calendar);
  for (const story of next.stories) {
    if (!isDraft(story) || story.status === 'Closed') continue;
    if (story.manual && options.includeManual) story.manual = false;
    if (story.manual) continue;
    if (options.recovery) {
      story.sprintId = startFor(story.requirementId);
      story.assigneeId = null;
    } else if (story.sprintId === null || story.sprintId === undefined) {
      story.sprintId = startFor(story.requirementId);
    }
  }
  const out = schedule(next, calendar, { optimize: true });
  for (const story of next.stories) {
    const entry = out.result[story.id];
    if (isDraft(story) && story.status !== 'Closed' && !story.manual && entry?.ok) {
      story.assigneeId = entry.person;
      story.sprintId = entry.startSprint ?? story.sprintId;
    }
  }
  return next;
}

/** Manager edit of one draft story's owner or sprint; marks it manual so auto-allocation keeps it. */
export function assignStory(
  ws: Workspace,
  storyId: string,
  change: { assigneeId?: string | null; sprintId?: number | null }
): Workspace {
  const next = clone(ws);
  const story = next.stories.find((entry) => entry.id === storyId);
  if (!story) throw new RelayError(`Story ${storyId} not found.`);
  if (!isDraft(story)) throw new RelayError('Imported or published Jira work is changed in Jira, not here.');
  if (change.assigneeId !== undefined) {
    const member = change.assigneeId ? next.members.find((entry) => entry.id === change.assigneeId) : undefined;
    if (change.assigneeId && !member) throw new RelayError('Unknown engineer.');
    if (member && !member.skills.includes(story.skill)) {
      throw new RelayError(`${member.name} does not have the ${story.skill} skill.`);
    }
    story.assigneeId = change.assigneeId;
  }
  if (change.sprintId !== undefined) story.sprintId = change.sprintId;
  story.manual = true;
  return next;
}

/** Release roadmap decision: which sprint a requirement may start in and must finish in. */
export function planRequirement(
  ws: Workspace,
  calendar: Calendar,
  requirementId: string,
  change: { startSprint?: number | null; targetSprint?: number | null }
): Workspace {
  const next = clone(ws);
  const req = next.requirements.find((entry) => entry.id === requirementId);
  if (!req) throw new RelayError(`Requirement ${requirementId} not found.`);
  if (change.startSprint !== undefined) {
    if (change.startSprint !== null && !sprintById(calendar, change.startSprint))
      throw new RelayError('Unknown sprint.');
    req.startSprint = change.startSprint ?? undefined;
    for (const story of next.stories) {
      if (story.requirementId === req.id && isDraft(story) && !story.manual && story.status !== 'Closed') {
        story.sprintId = change.startSprint ?? null;
        story.assigneeId = null;
      }
    }
  }
  if (change.targetSprint !== undefined) {
    const sprint = change.targetSprint === null ? undefined : sprintById(calendar, change.targetSprint);
    if (change.targetSprint !== null && !sprint) throw new RelayError('Unknown sprint.');
    req.targetSprint = sprint?.id;
    if (sprint) req.target = sprint.end;
  }
  if (req.startSprint && req.targetSprint && req.startSprint > req.targetSprint) {
    throw new RelayError('The start sprint must not be after the target sprint.');
  }
  return next;
}

/** Roadmap view: hours each requirement has scheduled in each sprint, plus the decisions above. */
export function roadmap(ws: Workspace, calendar: Calendar, out = schedule(ws, calendar)) {
  return ws.requirements.map((req) => {
    const stories = ws.stories.filter((story) => story.requirementId === req.id);
    const hoursBySprint = Object.fromEntries(
      calendar.sprints.map((sprint) => [
        sprint.id,
        sum(stories, (story) => {
          const entry = out.result[story.id];
          return entry?.ok
            ? sum(
                entry.slots.filter((slot) => out.days[slot.i].sprint === sprint.id),
                (slot) => slot.h
              )
            : 0;
        })
      ])
    );
    const forecast = out.forecasts.find((entry) => entry.id === req.id);
    const finishSprint = forecast?.end ? (out.days.find((day) => day.date === forecast.end)?.sprint ?? null) : null;
    return { requirement: req, hoursBySprint, forecast, finishSprint };
  });
}

/** Stories counted in a sprint: requested there, published there, or with scheduled hours there. */
export function sprintScope(ws: Workspace, out: ScheduleOutput, sprintId: number) {
  const inSprint = ws.stories.filter((story) => {
    if (story.sprintId === sprintId || (story.jiraSprintId ?? story.sprintId) === sprintId) return true;
    const entry = out.result[story.id];
    return entry?.ok ? entry.slots.some((slot) => out.days[slot.i].sprint === sprintId) : false;
  });
  return {
    stories: inSprint,
    inJira: inSprint.filter((story) => !isDraft(story)),
    drafts: inSprint.filter(isDraft),
    requirementIds: [...new Set(inSprint.map((story) => story.requirementId))]
  };
}

// ---------- What-if and recovery ----------

export interface LeaveChange {
  memberId: string;
  start: string;
  end: string;
}

export interface ScenarioResult {
  withLeave: Workspace;
  recovery: Workspace;
  lostBySprint: { sprintId: number; hours: number }[];
  lostHours: number;
  impact: {
    id: string;
    current: RequirementForecast;
    withLeave: RequirementForecast;
    recovery: RequirementForecast;
  }[];
  changes: {
    storyId: string;
    before: { assigneeId: string | null; sprintId: number | null };
    after: { assigneeId: string | null; sprintId: number | null };
  }[];
  /** Recovery is only claimed when no requirement ends worse than in the current plan. */
  restores: boolean;
  notes: string[];
}

export function simulateLeave(
  ws: Workspace,
  calendar: Calendar,
  change: LeaveChange,
  options: { includeManual?: boolean } = {}
): ScenarioResult {
  const member = ws.members.find((entry) => entry.id === change.memberId);
  if (!member) throw new RelayError('Unknown engineer.');
  if (member.loanOnly || Object.keys(member.lentDays ?? {}).length) {
    throw new RelayError('Loan availability changes require Capacity exchange review.');
  }
  let leaveDay = change.start;
  let worksDuringLeave = false;
  while (change.start && change.end && leaveDay <= change.end) {
    if (isWorkingDay(calendar, ws, member, leaveDay)) {
      worksDuringLeave = true;
      break;
    }
    leaveDay = addDays(leaveDay, 1);
  }
  if (!change.start || !change.end || change.end < change.start || !worksDuringLeave) {
    throw new RelayError('Select a valid working-day leave interval.');
  }
  const withLeave = clone(ws);
  withLeave.members
    .find((entry) => entry.id === member.id)
    ?.leave.push({ start: change.start, end: change.end, reason: 'Simulated leave' });
  const recovery = autoPlan(withLeave, calendar, { recovery: true, includeManual: options.includeManual });
  const current = schedule(ws, calendar);
  const leaveOut = schedule(withLeave, calendar);
  const recoveryOut = schedule(recovery, calendar);
  const lostBySprint = calendar.sprints
    .map((sprint) => ({
      sprintId: sprint.id,
      hours: sprintTotals(ws, current, sprint.id).cap - sprintTotals(withLeave, leaveOut, sprint.id).cap
    }))
    .filter((entry) => entry.hours > 0);
  const impact = ws.requirements
    .map((req) => ({
      id: req.id,
      current: current.forecasts.find((entry) => entry.id === req.id) as RequirementForecast,
      withLeave: leaveOut.forecasts.find((entry) => entry.id === req.id) as RequirementForecast,
      recovery: recoveryOut.forecasts.find((entry) => entry.id === req.id) as RequirementForecast
    }))
    .filter((entry) => entry.current.count > 0);
  const worse = (before: RequirementForecast, after: RequirementForecast) =>
    (before.status === 'On track' && after.status !== 'On track') ||
    (before.end !== null && (after.end === null || (after.end > before.end && after.status !== 'On track')));
  const restores = impact.every((entry) => !worse(entry.current, entry.recovery));
  const changes = recovery.stories
    .map((story) => {
      const before = withLeave.stories.find((entry) => entry.id === story.id);
      return before && (before.assigneeId !== story.assigneeId || before.sprintId !== story.sprintId)
        ? {
            storyId: story.id,
            before: { assigneeId: before.assigneeId, sprintId: before.sprintId },
            after: { assigneeId: story.assigneeId, sprintId: story.sprintId }
          }
        : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const notes: string[] = [];
  const fixedWork = ws.stories.filter(
    (story) => !isDraft(story) && story.assigneeId === member.id && story.status !== 'Closed'
  );
  if (fixedWork.length) {
    notes.push(
      `${fixedWork.length} Jira item(s) owned by ${member.name} keep their owner; reassign them in Jira if needed.`
    );
  }
  const manual = ws.stories.filter((story) => story.manual && isDraft(story)).length;
  if (manual && !options.includeManual)
    notes.push(`${manual} manually allocated stor${manual === 1 ? 'y was' : 'ies were'} kept as you set them.`);
  if (!ws.stories.some(isDraft))
    notes.push('No draft work exists yet, so the recovery can only show the impact on committed Jira work.');
  return {
    withLeave,
    recovery,
    lostBySprint,
    lostHours: sum(lostBySprint, (entry) => entry.hours),
    impact,
    changes,
    restores,
    notes
  };
}

// ---------- Jira execution ----------

export function executionRows(ws: Workspace, sprintId: number) {
  return ws.stories
    .filter((story) => !isDraft(story) && (story.jiraSprintId ?? story.sprintId) === sprintId)
    .map((story) => ({
      ...story,
      assigneeId: story.jiraAssigneeId ?? story.assigneeId,
      sprintId: story.jiraSprintId ?? story.sprintId,
      remaining: remaining(story)
    }));
}

export function progress(ws: Workspace, sprintId: number) {
  const rows = executionRows(ws, sprintId);
  const counts = Object.fromEntries(
    STORY_STATUSES.map((status) => [status, rows.filter((row) => row.status === status).length])
  ) as Record<StoryStatus, number>;
  const draftsInSprint = ws.stories.filter((story) => isDraft(story) && story.sprintId === sprintId).length;
  return {
    rows,
    counts,
    total: rows.length,
    closed: counts.Closed,
    remaining: sum(rows, (row) => row.remaining ?? 0),
    estimated: sum(rows, (row) => row.estimate),
    logged: sum(rows, (row) => row.logged),
    draftsInSprint
  };
}

export function carryover(ws: Workspace, calendar: Calendar, sprintId: number, out = schedule(ws, calendar)) {
  return executionRows(ws, sprintId)
    .filter((row) => row.status !== 'Closed')
    .map((row) => {
      const entry = out.result[row.id];
      const inSprint = entry?.ok
        ? sum(
            entry.slots.filter((slot) => (out.days[slot.i].sprint ?? Infinity) <= sprintId),
            (slot) => slot.h
          )
        : 0;
      return {
        ...row,
        carry: Math.max(0, (row.remaining ?? 0) - inSprint),
        finish: entry?.ok ? entry.endDate : null,
        reason: entry && !entry.ok ? entry.reason : null
      };
    })
    .filter((row) => row.carry > 0);
}

export function syncExecution(
  ws: Workspace,
  storyId: string,
  update: { status: StoryStatus; logged: number; remaining: number; readyOn?: string | null; blocker?: string }
): Workspace {
  const next = clone(ws);
  const story = next.stories.find((entry) => entry.id === storyId && !isDraft(entry));
  if (
    !story ||
    !STORY_STATUSES.includes(update.status) ||
    !Number.isFinite(update.logged) ||
    update.logged < 0 ||
    !Number.isFinite(update.remaining) ||
    update.remaining < 0 ||
    (update.status !== 'Closed' && update.remaining <= 0)
  ) {
    throw new RelayError('Enter a valid Jira status, logged hours and a positive remaining estimate for open work.');
  }
  story.status = update.status;
  story.logged = update.logged;
  story.remaining = update.status === 'Closed' ? 0 : update.remaining;
  if (update.status === 'Closed') story.closedOn = next.asOf;
  else delete story.closedOn;
  if (update.status === 'Blocked') {
    story.readyOn = update.readyOn ?? null;
    story.blocker = update.blocker || 'Unresolved Jira blocker';
  } else {
    delete story.readyOn;
    delete story.blocker;
  }
  next.stage = 'Draft';
  return next;
}

// ---------- Review, approve and publish ----------

export interface ReviewItem {
  level: 'error' | 'warning';
  storyId?: string;
  requirementId?: string;
  message: string;
}

export function review(ws: Workspace, calendar: Calendar, out = schedule(ws, calendar)): ReviewItem[] {
  const items: ReviewItem[] = [];
  for (const issue of out.issues) items.push({ level: 'error', storyId: issue.id, message: issue.reason });
  for (const story of ws.stories) {
    if (story.status === 'Closed') continue;
    if (!story.sprintId || !story.assigneeId) {
      items.push({ level: 'error', storyId: story.id, message: 'Needs an owner and a sprint.' });
      continue;
    }
    const entry = out.result[story.id];
    if (entry?.ok && isDraft(story) && entry.startSprint !== entry.endSprint) {
      items.push({
        level: 'warning',
        storyId: story.id,
        message: `Spans ${entry.startSprint ? `Sprint ${entry.startSprint}` : 'backlog'} to ${entry.endSprint ? `Sprint ${entry.endSprint}` : 'after the release'}; it will show as carry-over. Consider splitting it.`
      });
    }
  }
  for (const forecast of out.forecasts) {
    if (forecast.status === 'At risk') {
      items.push({
        level: 'error',
        requirementId: forecast.id,
        message: `Forecast ${forecast.end} is after the requested target.`
      });
    }
  }
  if (!ws.stories.some(isDraft) && ws.stage === 'Draft') {
    items.push({ level: 'warning', message: 'No new work to approve; the plan contains only imported Jira work.' });
  }
  return items;
}

export const canApprove = (ws: Workspace, calendar: Calendar) =>
  ws.stories.some(isDraft) && !review(ws, calendar).some((item) => item.level === 'error');

export function approve(ws: Workspace, calendar: Calendar): Workspace {
  if (!canApprove(ws, calendar)) throw new RelayError('Resolve planning issues before approval.');
  return { ...clone(ws), stage: 'Approved' };
}

export function publish(ws: Workspace, calendar: Calendar): { workspace: Workspace; published: Story[] } {
  if (ws.stage !== 'Approved' || !canApprove(ws, calendar)) throw new RelayError('A valid approved plan is required.');
  const next = clone(ws);
  const published: Story[] = [];
  for (const story of next.stories) {
    if (isDraft(story)) published.push(story);
    story.published = story.published || isDraft(story);
    story.jiraSprintId = story.sprintId;
    story.jiraAssigneeId = story.assigneeId;
    story.remaining = remaining(story);
    story.logged = story.logged || 0;
    story.manual = false;
  }
  next.stage = 'Published';
  return { workspace: next, published };
}

export function withHistory(ws: Workspace, label: string, time: string, actor?: string): Workspace {
  return { ...ws, history: [{ label, time, actor }, ...ws.history].slice(0, 200) };
}
