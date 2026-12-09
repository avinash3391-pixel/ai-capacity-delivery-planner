/**
 * The one capacity calculation shared by scheduling, scenarios, the exchange and the assistant.
 * Pure: the caller supplies the calendar, the workspace (planning date, reserve, team defaults) and the date.
 */
import type { Calendar, Member, Weekday, Workspace } from './types.js';

export const DEFAULT_WORKING_WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5];
export const DEFAULT_HOURS_PER_DAY = 8;

type CapacityWorkspace = Pick<Workspace, 'asOf' | 'reserve' | 'calendar'>;

/** ISO weekday of a date: 1 = Monday … 7 = Sunday. */
export const isoWeekday = (date: string): Weekday =>
  (((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1) as Weekday;

/** Rounds to the nearest half hour, so 7h × 80% = 5.5h rather than 5h. */
export const roundHalf = (hours: number) => Math.round(hours * 2) / 2;

export const teamLocation = (calendar: Calendar, ws: Pick<Workspace, 'calendar'>) =>
  ws.calendar?.location ?? calendar.defaultLocation ?? '';

export const memberLocation = (calendar: Calendar, ws: Pick<Workspace, 'calendar'>, member: Pick<Member, 'location'>) =>
  member.location ?? teamLocation(calendar, ws);

export const teamWeekdays = (calendar: Calendar, ws: Pick<Workspace, 'calendar'>): Weekday[] =>
  ws.calendar?.workingWeekdays ?? calendar.workingWeekdays ?? DEFAULT_WORKING_WEEKDAYS;

export const memberWeekdays = (
  calendar: Calendar,
  ws: Pick<Workspace, 'calendar'>,
  member: Pick<Member, 'weekdays'>
): Weekday[] => member.weekdays ?? teamWeekdays(calendar, ws);

/** Public holidays of a location; the calendar's default holidays when the location is unknown. */
export const holidaysFor = (calendar: Calendar, location: string): string[] =>
  calendar.locations?.[location]?.holidays ?? calendar.holidays;

/** Does this person normally work on this date (their working week and their location's holidays)? */
export function isWorkingDay(
  calendar: Calendar,
  ws: Pick<Workspace, 'calendar'>,
  member: Pick<Member, 'weekdays' | 'location'>,
  date: string
) {
  if (!memberWeekdays(calendar, ws, member).includes(isoWeekday(date))) return false;
  return !holidaysFor(calendar, memberLocation(calendar, ws, member)).includes(date);
}

/** Working days of the team's default calendar between two dates (inclusive). */
export function teamWorkingDates(calendar: Calendar, ws: Pick<Workspace, 'calendar'>, start: string, end: string) {
  const weekdays = teamWeekdays(calendar, ws);
  const holidays = new Set(holidaysFor(calendar, teamLocation(calendar, ws)));
  const out: string[] = [];
  for (let day = start; day <= end; day = nextDay(day)) {
    if (weekdays.includes(isoWeekday(day)) && !holidays.has(day)) out.push(day);
  }
  return out;
}

/** Productive hours on a normal working day: gross hours minus the team's support reserve. */
export const productiveHours = (member: Pick<Member, 'work'>, ws: Pick<Workspace, 'reserve'>) =>
  Math.max(0, roundHalf(member.work * (1 - ws.reserve / 100)));

/**
 * Hours this person can work on project tasks on this date.
 * Zero before the planning date, on leave, on non-working weekdays and on their location's holidays.
 * Visiting engineers have exactly the hours transferred to them; lent hours are deducted at home.
 */
export function capacity(calendar: Calendar, ws: CapacityWorkspace, member: Member, date: string): number {
  if (date < ws.asOf) return 0;
  if ((member.leave ?? []).some((range) => date >= range.start && date <= range.end)) return 0;
  if (member.loanOnly) return member.loanDays?.[date] ?? 0;
  if (!isWorkingDay(calendar, ws, member, date)) return 0;
  return Math.max(0, productiveHours(member, ws) - (member.lentDays?.[date] ?? 0));
}

/** Hours a loan at `pct` takes from this person on this date: a share of their own productive day. */
export function loanHoursOn(calendar: Calendar, ws: CapacityWorkspace, member: Member, date: string, pct: number) {
  if (date < ws.asOf || member.loanOnly) return 0;
  if ((member.leave ?? []).some((range) => date >= range.start && date <= range.end)) return 0;
  if (!isWorkingDay(calendar, ws, member, date)) return 0;
  return roundHalf((productiveHours(member, ws) * pct) / 100);
}

/** Standard productive day of a team, used to size a request before a specific engineer is matched. */
export const standardProductiveDay = (ws: Pick<Workspace, 'reserve' | 'calendar'>) =>
  Math.max(0, roundHalf((ws.calendar?.hoursPerDay ?? DEFAULT_HOURS_PER_DAY) * (1 - ws.reserve / 100)));

function nextDay(iso: string) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
