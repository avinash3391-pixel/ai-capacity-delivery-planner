const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string | undefined): value is string {
  if (!value || !ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function toEpochDay(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

export function fromEpochDay(epochDay: number): string {
  return new Date(epochDay * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromEpochDay(toEpochDay(date) + days);
}

export function daysBetween(start: string, end: string): number {
  return toEpochDay(end) - toEpochDay(start);
}

/** 0 = Sunday ... 6 = Saturday. */
export function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function maxDate(...dates: (string | undefined)[]): string | undefined {
  return dates
    .filter(isIsoDate)
    .reduce<string | undefined>((max, date) => (!max || date > max ? date : max), undefined);
}

export function minDate(...dates: (string | undefined)[]): string | undefined {
  return dates
    .filter(isIsoDate)
    .reduce<string | undefined>((min, date) => (!min || date < min ? date : min), undefined);
}

export function eachDate(start: string, end: string): string[] {
  const dates: string[] = [];
  for (let day = toEpochDay(start), last = toEpochDay(end); day <= last; day++) dates.push(fromEpochDay(day));
  return dates;
}

export function roundHours(value: number): number {
  return Math.round(value * 10) / 10;
}

export function formatHours(value: number): string {
  const rounded = roundHours(value);
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} h`;
}

export function formatDisplayDate(date: string | undefined, fallback = 'not provided'): string {
  if (!isIsoDate(date)) return date ?? fallback;
  const human = new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(new Date(`${date}T00:00:00Z`));
  return `${human} (${date})`;
}

export function formatShortDate(date: string): string {
  if (!isIsoDate(date)) return date;
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`)
  );
}
