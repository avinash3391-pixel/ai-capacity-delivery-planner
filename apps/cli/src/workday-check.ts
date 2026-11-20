import '@planner/platform/load-env';
import { WorkdayProvider } from '@planner/connectors';

try {
  const provider = new WorkdayProvider({
    tokenUrl: required('WORKDAY_TOKEN_URL'),
    reportUrl: required('WORKDAY_REPORT_URL'),
    clientId: required('WORKDAY_CLIENT_ID'),
    clientSecret: required('WORKDAY_CLIENT_SECRET'),
    defaultCapacityHours: optionalNumber('WORKDAY_DEFAULT_CAPACITY_HOURS', 160)
  });
  const employees = await provider.getEmployeesWithAvailability();
  const configuredTeamId = process.env.PLANNING_TEAM_ID?.trim();
  const selectedEmployees = configuredTeamId
    ? employees.filter((employee) => employee.teamId === configuredTeamId)
    : employees;

  console.log('Workday integration check passed.');
  console.log(`Employee rows: ${employees.length}`);
  console.log(`Distinct teams: ${new Set(employees.map((employee) => employee.teamId)).size}`);
  console.log(`Employees in configured team: ${selectedEmployees.length}`);
  console.log(`Employees with skills: ${selectedEmployees.filter((employee) => employee.skills.length).length}`);
  console.log(
    `Employees with available capacity: ${selectedEmployees.filter((employee) => (employee.capacityHours ?? 0) - (employee.unavailableHours ?? 0) - (employee.committedHours ?? 0) > 0).length}`
  );

  if (configuredTeamId && !selectedEmployees.length) process.exitCode = 2;
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Workday integration check failed: ${message}`);
  process.exitCode = 1;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function optionalNumber(name: string, fallback: number): number {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative number.`);
  return parsed;
}
