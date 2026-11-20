import type { Employee, Holiday, PlanningDataset } from '@planner/domain';
import { addDays, dayOfWeek, eachDate } from './dates.js';

export interface WorkCalendar {
  workdaysPerWeek: number;
  hoursPerWorkday: number;
  holidays: Holiday[];
  /** Used when a person has no recorded overhead, e.g. the team meeting-load factor. */
  defaultOverheadHoursPerDay: number;
}

export function calendarFor(dataset: PlanningDataset): WorkCalendar {
  return {
    workdaysPerWeek: dataset.planningWindow?.workdaysPerWeek ?? 5,
    hoursPerWorkday: dataset.planningWindow?.hoursPerWorkday ?? 8,
    holidays: dataset.holidays ?? [],
    defaultOverheadHoursPerDay: dataset.teamMeetingLoadHoursPerDay ?? 0
  };
}

/** Work weeks start on Monday: a 5-day week is Monday-Friday, a 6-day week adds Saturday. */
export function isWorkingWeekday(date: string, workdaysPerWeek: number): boolean {
  const mondayBased = (dayOfWeek(date) + 6) % 7;
  return mondayBased < workdaysPerWeek;
}

export function weekdaysBetween(start: string, end: string, workdaysPerWeek: number): string[] {
  if (end < start) return [];
  return eachDate(start, end).filter((date) => isWorkingWeekday(date, workdaysPerWeek));
}

export function holidayOn(date: string, calendar: WorkCalendar, location?: string): Holiday | undefined {
  return calendar.holidays.find(
    (holiday) =>
      holiday.date === date &&
      (!holiday.locations?.length || (location !== undefined && holiday.locations.includes(location)))
  );
}

export function workingDaysBetween(start: string, end: string, calendar: WorkCalendar, location?: string): string[] {
  return weekdaysBetween(start, end, calendar.workdaysPerWeek).filter((date) => !holidayOn(date, calendar, location));
}

export function isEmployeeActive(employee: Employee, date: string): boolean {
  return (!employee.activeFrom || date >= employee.activeFrom) && (!employee.activeTo || date <= employee.activeTo);
}

export function leaveHoursOn(employee: Employee, date: string, fullDayHours: number): number {
  const leave = employee.leavePeriods?.find((period) => period.startDate <= date && period.endDate >= date);
  if (!leave) return 0;
  return Math.min(fullDayHours, leave.hoursPerDay ?? fullDayHours);
}

/** Next working day after `date`, skipping weekends and holidays. */
export function nextWorkingDay(date: string, calendar: WorkCalendar, location?: string): string {
  let candidate = addDays(date, 1);
  for (let guard = 0; guard < 366; guard++) {
    if (isWorkingWeekday(candidate, calendar.workdaysPerWeek) && !holidayOn(candidate, calendar, location)) break;
    candidate = addDays(candidate, 1);
  }
  return candidate;
}
