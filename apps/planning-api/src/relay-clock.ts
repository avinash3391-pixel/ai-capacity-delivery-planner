/** The fixed date has already been validated by loadConfig. */
export function createRelayClock(demoAsOfDate?: string, systemClock: () => Date = () => new Date()): () => Date {
  if (!demoAsOfDate) return systemClock;
  const timestamp = Date.parse(`${demoAsOfDate}T12:00:00Z`);
  return () => new Date(timestamp);
}
