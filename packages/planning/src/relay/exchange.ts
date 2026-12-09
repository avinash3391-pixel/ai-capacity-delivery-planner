/** Cross-team Capacity exchange: one shared calendar, skill-aware matching and loans that never hurt committed plans. */
import { capacity, loanHoursOn, roundHalf, standardProductiveDay, teamWorkingDates } from './capacity.js';
import { RelayError, remaining, schedule } from './engine.js';
import type {
  Calendar,
  Loan,
  Member,
  MovedStory,
  Network,
  Proposal,
  ResourceRequest,
  ScheduleOutput,
  Story,
  TimelineEvent,
  Workspace
} from './types.js';

const clone = <T>(value: T): T => structuredClone(value);
const sum = <T>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);

export const SUPPORTED_SKILLS = [
  'Backend',
  'Frontend',
  'Java',
  'React',
  'Mobile',
  'API',
  'SQL',
  'QA',
  'Node.js'
] as const;

const team = (network: Network, id: string) => network.teams.find((entry) => entry.id === id);
const workspace = (network: Network, id: string) => {
  const ws = network.workspaces[id];
  if (!ws) throw new RelayError(`Unknown team ${id}.`);
  return ws;
};
const requestOf = (network: Network, id: string) => {
  const request = network.requests.find((entry) => entry.id === id);
  if (!request) throw new RelayError(`Request ${id} not found.`);
  return request;
};
const isOpenProposal = (proposal: Proposal) => proposal.status === 'Requested' || proposal.status === 'Donor approved';
const activeLoans = (network: Network, requestId: string) =>
  network.loans.filter((loan) => loan.requestId === requestId && loan.status === 'Active');

export const activeCount = (network: Network, request: ResourceRequest) => activeLoans(network, request.id).length;
export const pendingCount = (network: Network, request: ResourceRequest) =>
  network.proposals.filter((proposal) => proposal.requestId === request.id && isOpenProposal(proposal)).length;

export function requestStatus(network: Network, request: ResourceRequest) {
  if (request.cancelled) return 'Cancelled';
  const active = activeCount(network, request);
  if (active >= request.count) return 'Filled';
  if (pendingCount(network, request)) return 'In review';
  return active ? 'Partially filled' : 'Open';
}

const addDay = (iso: string) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

const datesInSprints = (calendar: Calendar, from: number, to: number) =>
  calendar.sprints
    .filter((sprint) => sprint.id >= from && sprint.id <= to)
    .flatMap((sprint) => {
      const out: string[] = [];
      for (let day = sprint.start; day <= sprint.end; day = addDay(day)) out.push(day);
      return out;
    });

/** Every date in the request window from the requesting team's planning date. Hours per date depend on the engineer. */
export function loanDates(
  network: Network,
  calendar: Calendar,
  request: Pick<ResourceRequest, 'teamId' | 'from' | 'to'>
) {
  const asOf = workspace(network, request.teamId).asOf;
  return datesInSprints(calendar, request.from, request.to).filter((day) => day >= asOf);
}

/** Requested hours before a match: the requesting team's working days × its standard productive day × allocation. */
function requestedHoursPerEngineer(
  network: Network,
  calendar: Calendar,
  request: Pick<ResourceRequest, 'teamId' | 'from' | 'to' | 'pct'>
) {
  const ws = workspace(network, request.teamId);
  const days = loanDates(network, calendar, request);
  const working = days.length ? teamWorkingDates(calendar, ws, days[0], days[days.length - 1]) : [];
  return working.length * roundHalf((standardProductiveDay(ws) * request.pct) / 100);
}

export const requestHours = (network: Network, calendar: Calendar, request: ResourceRequest) =>
  requestedHoursPerEngineer(network, calendar, request) * request.count;

export const allocatedHours = (network: Network, request: ResourceRequest) =>
  sum(activeLoans(network, request.id), (loan) => loan.hours);

export interface TeamMetrics {
  cap: number;
  used: number;
  free: number;
  demand: number;
  gap: number;
  overdue: number;
  people: number;
  idle: number;
  incomplete: boolean;
  loads: { id: string; cap: number; used: number }[];
}

/** Capacity, scheduled work, sprint gap and idle members of one team in one sprint. */
export function metrics(network: Network, calendar: Calendar, teamId: string, sprintId: number): TeamMetrics {
  const ws = workspace(network, teamId);
  const out = schedule(ws, calendar);
  const loads = out.utilization[sprintId] ?? [];
  const work = ws.stories.filter((story) => story.sprintId === sprintId && story.status !== 'Closed');
  const gap = sum(work, (story) => {
    const entry = out.result[story.id];
    const inSprint = entry?.ok
      ? sum(
          entry.slots.filter((slot) => (out.days[slot.i].sprint ?? Infinity) <= sprintId),
          (slot) => slot.h
        )
      : 0;
    return Math.max(0, remaining(story) - inSprint);
  });
  const cap = sum(loads, (load) => load.cap);
  const used = sum(loads, (load) => load.used);
  return {
    cap,
    used,
    free: cap - used,
    demand: sum(work, remaining),
    gap,
    overdue: work.filter((story) => {
      const entry = out.result[story.id];
      return !entry?.ok || (entry.endSprint ?? Infinity) > sprintId;
    }).length,
    people: ws.members.length,
    idle: loads.filter((load) => load.cap > 0 && load.used === 0).length,
    incomplete:
      ws.requirements.some((req) => !ws.stories.some((story) => story.requirementId === req.id)) ||
      ws.stories.some(
        (story) => story.status !== 'Closed' && (story.sprintId === null || story.sprintId === undefined)
      ),
    loads
  };
}

/** No committed story may finish later, and no requirement may end worse, after the change. */
export function baselineProtected(before: Workspace, after: Workspace, calendar: Calendar): boolean {
  const b = schedule(before, calendar);
  const a = schedule(after, calendar);
  for (const story of before.stories) {
    if (story.status === 'Closed' || story.sprintId === null || story.sprintId === undefined) continue;
    const x = b.result[story.id];
    const y = a.result[story.id];
    if (x?.ok && (!y?.ok || (y.endSprint ?? Infinity) > Math.max(story.sprintId, x.endSprint ?? Infinity)))
      return false;
    if (x?.ok && y?.ok && (x.endSprint ?? Infinity) > story.sprintId && y.endDate > x.endDate) return false;
  }
  for (const forecast of b.forecasts) {
    const now = a.forecasts.find((entry) => entry.id === forecast.id);
    if (
      forecast.end &&
      (!now?.end ||
        (forecast.status === 'On track' && now.status !== 'On track') ||
        (forecast.status === 'At risk' && now.end > forecast.end))
    ) {
      return false;
    }
  }
  return a.issues.length <= b.issues.length;
}

export interface Assessment {
  requestId: string;
  donorTeamId: string;
  personId: string;
  consolidate: boolean;
  hours: number;
  dayHours: Record<string, number>;
  moved: MovedStory[];
  donorPlan: Workspace;
  recipientPlan: Workspace;
  visitorId: string;
  beforeGap: number;
  afterGap: number;
  utilized: number;
  donorBefore: ScheduleOutput;
  donorAfter: ScheduleOutput;
  recipientBefore: ScheduleOutput;
  recipientAfter: ScheduleOutput;
}

/** Is lending this engineer feasible without harming either team's committed plan? Null when not. */
export function assess(
  network: Network,
  calendar: Calendar,
  requestId: string,
  donorTeamId: string,
  personId: string,
  consolidate = false
): Assessment | null {
  const request = network.requests.find((entry) => entry.id === requestId);
  const donor = network.workspaces[donorTeamId];
  const member = donor?.members.find((entry) => entry.id === personId);
  if (!request || request.cancelled || !donor || !member || donorTeamId === request.teamId || member.loanOnly)
    return null;
  if (!member.skills.includes(request.skill) || activeCount(network, request) >= request.count) return null;
  const dates = loanDates(network, calendar, request);
  if (!dates.length || dates.some((date) => (member.lentDays?.[date] ?? 0) > 0)) return null;
  // Spare capacity is never promised while the lending team still has unallocated scope.
  if (
    donor.stories.some(
      (story) => story.status !== 'Closed' && (story.sprintId === null || story.sprintId === undefined)
    ) ||
    donor.requirements.some((req) => !donor.stories.some((story) => story.requirementId === req.id))
  ) {
    return null;
  }
  // Each loan day is the allocation share of the engineer's own productive day; no hours on their days off.
  const dayHours: Record<string, number> = {};
  for (const date of dates) {
    const hours = loanHoursOn(calendar, donor, member, date, request.pct);
    if (hours <= 0) continue;
    if (capacity(calendar, donor, member, date) < hours) return null;
    dayHours[date] = hours;
  }
  if (!Object.keys(dayHours).length) return null;
  const trial = clone(donor);
  const target = trial.members.find((entry) => entry.id === personId) as Member;
  target.lentDays = { ...target.lentDays, ...dayHours };
  const moved: MovedStory[] = [];
  const donorBefore = schedule(donor, calendar);
  if (consolidate) {
    const tasks = trial.stories.filter(
      (story) =>
        story.assigneeId === personId &&
        story.status !== 'Closed' &&
        story.sprintId !== null &&
        story.sprintId !== undefined &&
        (donorBefore.result[story.id]?.ok
          ? (donorBefore.result[story.id] as { slots: { i: number }[] }).slots.some(
              (slot) => donorBefore.days[slot.i].date in dayHours
            )
          : false)
    );
    for (const story of tasks) {
      if (story.imported || story.published || story.status !== 'To do') return null;
      let best: { id: string; load: number } | null = null;
      for (const candidate of trial.members.filter(
        (entry) => entry.id !== personId && !entry.loanOnly && entry.skills.includes(story.skill)
      )) {
        const previous = story.assigneeId;
        story.assigneeId = candidate.id;
        const out = schedule(trial, calendar);
        const fit = out.result[story.id];
        const load = (out.utilization[story.sprintId as number] ?? []).find((entry) => entry.id === candidate.id);
        if (
          fit?.ok &&
          (fit.endSprint ?? Infinity) <= (story.sprintId as number) &&
          load &&
          (!best || load.used / load.cap < best.load)
        ) {
          best = { id: candidate.id, load: load.used / load.cap };
        }
        story.assigneeId = previous;
      }
      if (!best) return null;
      story.assigneeId = best.id;
      moved.push({
        id: story.id,
        title: story.title,
        from: personId,
        to: best.id,
        hours: remaining(story),
        sprintId: story.sprintId as number
      });
    }
    if (!moved.length) return null;
  }
  if (donorBefore.issues.length || !baselineProtected(donor, trial, calendar)) return null;

  const recipient = workspace(network, request.teamId);
  const dest = clone(recipient);
  const visitorId = `loan-${donorTeamId}-${personId}-${request.id}`;
  dest.members.push({
    ...clone(member),
    id: visitorId,
    homeId: member.id,
    homeTeam: donorTeamId,
    role: `Visiting ${member.role}`,
    loanOnly: true,
    loanDays: dayHours,
    lentDays: {},
    leave: []
  });
  // Only unassigned draft work is given to the visitor; existing Jira ownership is unchanged.
  const planned = schedule(dest, calendar);
  for (const story of dest.stories) {
    const entry = planned.result[story.id];
    if (
      !story.assigneeId &&
      !story.imported &&
      !story.published &&
      story.status === 'To do' &&
      story.skill === request.skill &&
      (story.sprintId ?? 0) >= request.from &&
      (story.sprintId ?? 0) <= request.to &&
      entry?.ok &&
      entry.person === visitorId
    ) {
      story.assigneeId = visitorId;
    }
  }
  const recipientBefore = schedule(recipient, calendar);
  const recipientAfter = schedule(dest, calendar);
  const relevant = dest.stories.filter(
    (story) =>
      story.skill === request.skill &&
      (story.sprintId ?? 0) >= request.from &&
      (story.sprintId ?? 0) <= request.to &&
      story.status !== 'Closed'
  );
  const deficit = (ws: Workspace, out: ScheduleOutput) =>
    sum(relevant, (story) => {
      const current = ws.stories.find((entry) => entry.id === story.id) as Story;
      const entry = out.result[story.id];
      const done = entry?.ok
        ? sum(
            entry.slots.filter((slot) => (out.days[slot.i].sprint ?? Infinity) <= (story.sprintId ?? 0)),
            (slot) => slot.h
          )
        : 0;
      return Math.max(0, remaining(current) - done);
    });
  const utilized = sum(
    Object.values(recipientAfter.utilization)
      .flat()
      .filter((load) => load.id === visitorId),
    (load) => load.used
  );
  if (!baselineProtected(recipient, dest, calendar)) return null;
  return {
    requestId: request.id,
    donorTeamId,
    personId,
    consolidate,
    hours: sum(Object.values(dayHours), (hours) => hours),
    dayHours,
    moved,
    donorPlan: trial,
    recipientPlan: dest,
    visitorId,
    beforeGap: deficit(recipient, recipientBefore),
    afterGap: deficit(dest, recipientAfter),
    utilized,
    donorBefore,
    donorAfter: schedule(trial, calendar),
    recipientBefore,
    recipientAfter
  };
}

/** Feasible engineers for a request: direct matches first, then those freed by consolidating draft work. */
export function matches(network: Network, calendar: Calendar, request: ResourceRequest): Assessment[] {
  if (request.cancelled || activeCount(network, request) >= request.count) return [];
  const out: Assessment[] = [];
  for (const info of network.teams.filter((entry) => entry.id !== request.teamId)) {
    const ws = network.workspaces[info.id];
    if (!ws) continue;
    for (const member of ws.members.filter((entry) => !entry.loanOnly && entry.skills.includes(request.skill))) {
      const found =
        assess(network, calendar, request.id, info.id, member.id) ??
        assess(network, calendar, request.id, info.id, member.id, true);
      if (found) out.push(found);
    }
  }
  return out.sort(
    (a, b) =>
      Number(a.consolidate) - Number(b.consolidate) ||
      b.utilized - a.utilized ||
      a.moved.length - b.moved.length ||
      a.personId.localeCompare(b.personId)
  );
}

/** Fingerprint of a previewed loan so approval fails if either plan changed since the preview. */
export function signature(a: Assessment): string {
  return JSON.stringify({
    days: a.dayHours,
    moved: a.moved,
    assign: a.recipientPlan.stories.map((story) => [story.id, story.assigneeId]),
    beforeGap: a.beforeGap,
    afterGap: a.afterGap,
    donor: a.donorAfter.forecasts.map((entry) => [entry.id, entry.end, entry.status]),
    recipient: a.recipientAfter.forecasts.map((entry) => [entry.id, entry.end, entry.status])
  });
}

const event = (actor: string, text: string, at: string): TimelineEvent => ({ at, actor, text });

export function createRequest(
  network: Network,
  calendar: Calendar,
  input: Omit<ResourceRequest, 'id' | 'cancelled'>
): Network {
  const validSprint = (id: number) => calendar.sprints.some((sprint) => sprint.id === id);
  if (
    !team(network, input.teamId) ||
    !(SUPPORTED_SKILLS as readonly string[]).includes(input.skill) ||
    ![50, 100].includes(input.pct) ||
    !validSprint(input.from) ||
    !validSprint(input.to) ||
    input.to < input.from ||
    !Number.isInteger(input.count) ||
    input.count < 1 ||
    input.count > 5 ||
    !input.reason.trim() ||
    !loanDates(network, calendar, input).length
  ) {
    throw new RelayError('Select a valid team, skill, allocation, duration and reason.');
  }
  const next = clone(network);
  next.requests.unshift({ ...input, reason: input.reason.trim(), id: `REQ-${next.next++}` });
  return next;
}

export function withdrawRequest(network: Network, requestId: string): Network {
  const next = clone(network);
  const request = requestOf(next, requestId);
  if (activeCount(next, request) || pendingCount(next, request)) {
    throw new RelayError('Cancel pending matches first; active loans cannot be withdrawn.');
  }
  request.cancelled = true;
  return next;
}

export function propose(
  network: Network,
  calendar: Calendar,
  input: { requestId: string; donorTeamId: string; personId: string; consolidate: boolean },
  actor: string,
  at: string
): Network {
  const request = requestOf(network, input.requestId);
  if (activeCount(network, request) + pendingCount(network, request) >= request.count) {
    throw new RelayError('This request already has enough active or pending matches.');
  }
  const overlapping = network.proposals.some(
    (proposal) =>
      proposal.donorTeamId === input.donorTeamId &&
      proposal.personId === input.personId &&
      isOpenProposal(proposal) &&
      loanDates(network, calendar, requestOf(network, proposal.requestId)).some((date) =>
        loanDates(network, calendar, request).includes(date)
      )
  );
  if (overlapping) throw new RelayError('This engineer already has an overlapping pending proposal.');
  const found = assess(network, calendar, input.requestId, input.donorTeamId, input.personId, input.consolidate);
  if (!found) throw new RelayError('No longer feasible. Refresh matches.');
  const next = clone(network);
  next.proposals.unshift({
    id: `LOAN-${next.next++}`,
    ...input,
    status: 'Requested',
    signature: signature(found),
    timeline: [event(actor, 'Requested the loan', at)]
  });
  return next;
}

const proposalOf = (network: Network, id: string) => {
  const proposal = network.proposals.find((entry) => entry.id === id);
  if (!proposal) throw new RelayError(`Proposal ${id} not found.`);
  return proposal;
};

const stillValid = (network: Network, calendar: Calendar, proposal: Proposal) => {
  const found = assess(
    network,
    calendar,
    proposal.requestId,
    proposal.donorTeamId,
    proposal.personId,
    proposal.consolidate
  );
  if (!found || signature(found) !== proposal.signature) {
    throw new RelayError('A plan changed since this preview. Cancel and create a new proposal.');
  }
  return found;
};

/** Step 1: the lending (donor) team's manager approves. */
export function approveAsDonor(
  network: Network,
  calendar: Calendar,
  proposalId: string,
  actor: string,
  at: string
): Network {
  const proposal = proposalOf(network, proposalId);
  if (proposal.status !== 'Requested') throw new RelayError('This proposal is not awaiting donor approval.');
  stillValid(network, calendar, proposal);
  const next = clone(network);
  const updated = proposalOf(next, proposalId);
  updated.status = 'Donor approved';
  updated.timeline.push(event(actor, 'Lending manager approved; engineer identity shared with the borrowing team', at));
  return next;
}

/** Step 2: the borrowing (recipient) team's manager confirms; both plans are updated atomically. */
export function activate(network: Network, calendar: Calendar, proposalId: string, actor: string, at: string): Network {
  const proposal = proposalOf(network, proposalId);
  if (proposal.status !== 'Donor approved') throw new RelayError('Lending manager approval is required first.');
  const found = stillValid(network, calendar, proposal);
  const next = clone(network);
  const request = requestOf(next, proposal.requestId);
  const apply = (teamId: string, plan: Workspace) => {
    next.workspaces[teamId] = { ...plan, stage: 'Draft' };
  };
  apply(proposal.donorTeamId, found.donorPlan);
  apply(request.teamId, found.recipientPlan);
  const updated = proposalOf(next, proposalId);
  updated.status = 'Active';
  updated.timeline.push(event(actor, 'Borrowing manager confirmed; loan active and both plans recalculated', at));
  next.loans.push({
    id: proposal.id,
    requestId: request.id,
    donorTeamId: proposal.donorTeamId,
    recipientTeamId: request.teamId,
    personId: proposal.personId,
    visitorId: found.visitorId,
    from: request.from,
    to: request.to,
    pct: request.pct,
    skill: request.skill,
    hours: found.hours,
    dayHours: found.dayHours,
    moved: found.moved,
    status: 'Active'
  });
  return next;
}

export function decline(network: Network, proposalId: string, actor: string, at: string): Network {
  const next = clone(network);
  const proposal = proposalOf(next, proposalId);
  if (proposal.status !== 'Requested')
    throw new RelayError('Only proposals awaiting the lending manager can be declined.');
  proposal.status = 'Declined';
  proposal.timeline.push(event(actor, 'Lending manager declined', at));
  return next;
}

export function cancelProposal(network: Network, proposalId: string, actor: string, at: string): Network {
  const next = clone(network);
  const proposal = proposalOf(next, proposalId);
  if (!isOpenProposal(proposal)) throw new RelayError('Only pending proposals can be cancelled.');
  proposal.status = 'Cancelled';
  proposal.timeline.push(event(actor, 'Cancelled', at));
  return next;
}

/** Ends a loan early from `effectiveDate`: hours return to the home team; visitor drafts go back to the backlog. */
export function returnLoan(
  network: Network,
  loanId: string,
  effectiveDate: string,
  actor: string,
  at: string
): Network {
  const next = clone(network);
  const loan = next.loans.find((entry) => entry.id === loanId);
  if (!loan || loan.status !== 'Active') throw new RelayError('Only active loans can be returned.');
  const donor = workspace(next, loan.donorTeamId);
  const recipient = workspace(next, loan.recipientTeamId);
  const date = effectiveDate < recipient.asOf ? recipient.asOf : effectiveDate;
  const home = donor.members.find((entry) => entry.id === loan.personId);
  const visitor = recipient.members.find((entry) => entry.id === loan.visitorId);
  const before = (days: Record<string, number>) =>
    Object.fromEntries(Object.entries(days).filter(([day]) => day < date || !(day in loan.dayHours)));
  if (home?.lentDays) home.lentDays = before(home.lentDays);
  if (visitor?.loanDays) visitor.loanDays = before(visitor.loanDays);
  loan.dayHours = Object.fromEntries(Object.entries(loan.dayHours).filter(([day]) => day < date));
  for (const story of recipient.stories) {
    if (story.assigneeId === loan.visitorId && story.status !== 'Closed' && !story.imported && !story.published) {
      story.assigneeId = null;
      story.manual = false;
    }
  }
  loan.hours = sum(Object.values(loan.dayHours), (hours) => hours);
  loan.status = 'Returned';
  loan.returnedOn = date;
  donor.stage = 'Draft';
  recipient.stage = 'Draft';
  const proposal = next.proposals.find((entry) => entry.id === loanId);
  proposal?.timeline.push(event(actor, `Returned to the home team from ${date}`, at));
  return next;
}

/** Extends an active loan to a later sprint when the lending team's plan is still protected. */
export function extendLoan(
  network: Network,
  calendar: Calendar,
  loanId: string,
  toSprint: number,
  actor: string,
  at: string
): Network {
  const loan = network.loans.find((entry) => entry.id === loanId);
  if (!loan || loan.status !== 'Active') throw new RelayError('Only active loans can be extended.');
  if (toSprint <= loan.to || !calendar.sprints.some((sprint) => sprint.id === toSprint)) {
    throw new RelayError('Choose a later sprint in the calendar.');
  }
  const donor = workspace(network, loan.donorTeamId);
  const member = donor.members.find((entry) => entry.id === loan.personId) as Member;
  const extraHours: Record<string, number> = {};
  for (const day of datesInSprints(calendar, loan.to + 1, toSprint).filter((date) => date >= donor.asOf)) {
    const hours = loanHoursOn(calendar, donor, member, day, loan.pct);
    if (hours <= 0) continue;
    if ((member.lentDays?.[day] ?? 0) > 0 || capacity(calendar, donor, member, day) < hours) {
      throw new RelayError(`${member.name} does not have ${hours} h free on ${day}.`);
    }
    extraHours[day] = hours;
  }
  const trial = clone(donor);
  const lent = trial.members.find((entry) => entry.id === member.id) as Member;
  lent.lentDays = { ...lent.lentDays, ...extraHours };
  if (!baselineProtected(donor, trial, calendar)) {
    throw new RelayError('Extending would delay the lending team’s committed work.');
  }
  const next = clone(network);
  next.workspaces[loan.donorTeamId] = { ...trial, stage: 'Draft' };
  const recipient = workspace(next, loan.recipientTeamId);
  const visitor = recipient.members.find((entry) => entry.id === loan.visitorId);
  if (visitor) visitor.loanDays = { ...visitor.loanDays, ...extraHours };
  const updated = next.loans.find((entry) => entry.id === loanId) as Loan;
  updated.dayHours = { ...updated.dayHours, ...extraHours };
  updated.to = toSprint;
  updated.hours = sum(Object.values(updated.dayHours), (hours) => hours);
  next.proposals
    .find((entry) => entry.id === loanId)
    ?.timeline.push(event(actor, `Extended to Sprint ${toSprint}`, at));
  return next;
}

/** Free hours by skill vs requested hours by skill for one sprint (skills overlap; never add them up). */
export function skillBalance(network: Network, calendar: Calendar, sprintId: number, skills: readonly string[]) {
  const open = network.requests.filter(
    (request) => !request.cancelled && activeCount(network, request) < request.count
  );
  return skills.map((skill) => {
    let supply = 0;
    for (const info of network.teams) {
      const ws = network.workspaces[info.id];
      if (!ws) continue;
      const loads = schedule(ws, calendar).utilization[sprintId] ?? [];
      for (const load of loads) {
        const member = ws.members.find((entry) => entry.id === load.id);
        if (member && !member.loanOnly && member.skills.includes(skill)) supply += load.cap - load.used;
      }
    }
    const requested = sum(
      open.filter((request) => request.skill === skill && request.from <= sprintId && request.to >= sprintId),
      (request) =>
        (request.count - activeCount(network, request)) *
        requestedHoursPerEngineer(network, calendar, {
          teamId: request.teamId,
          from: sprintId,
          to: sprintId,
          pct: request.pct
        })
    );
    return { skill, supply, requested };
  });
}
