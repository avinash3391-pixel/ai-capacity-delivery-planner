import type { Employee, LeavePeriod, SkillLevel, SkillProfile } from '@planner/domain';
import { ResilientHttpClient } from './http.js';
import type { AvailabilityProvider, SkillProvider } from './interfaces.js';

export interface WorkdayProviderConfig {
  tokenUrl: string;
  reportUrl: string;
  clientId: string;
  clientSecret: string;
  defaultCapacityHours?: number;
  /** Optional absence report (employeeId, startDate, endDate, hoursPerDay); only dates are read. */
  absenceReportUrl?: string;
  /** "calendar" derives capacity from the working calendar, FTE and absences instead of reported aggregates. */
  capacityMode?: 'aggregate' | 'calendar';
  userAgent?: string;
  timeoutMs?: number;
  http?: ResilientHttpClient;
}

type ReportRow = Record<string, unknown>;

export class WorkdayProvider implements SkillProvider, AvailabilityProvider {
  private employeesPromise?: Promise<Employee[]>;
  private readonly http: ResilientHttpClient;

  constructor(private readonly config: WorkdayProviderConfig) {
    this.http =
      config.http ??
      new ResilientHttpClient({ service: 'Workday', userAgent: config.userAgent, timeoutMs: config.timeoutMs });
  }

  get providesLeaveSchedule(): boolean {
    return Boolean(this.config.absenceReportUrl);
  }

  async getEmployees(): Promise<Employee[]> {
    this.employeesPromise ??= this.fetchEmployees();
    return structuredClone(await this.employeesPromise);
  }

  async getEmployeesWithAvailability(): Promise<Employee[]> {
    return this.getEmployees();
  }

  private async fetchEmployees(): Promise<Employee[]> {
    const accessToken = await this.fetchAccessToken();
    const rows = this.reportRows(
      await this.http.json<unknown>(this.config.reportUrl, { headers: { Authorization: `Bearer ${accessToken}` } })
    );
    if (!rows.length) throw new Error('Workday report returned no employee rows.');
    const absences = this.config.absenceReportUrl
      ? await this.fetchAbsences(accessToken)
      : new Map<string, LeavePeriod[]>();
    return rows.map((row, index) => this.toEmployee(row, index, absences));
  }

  private async fetchAbsences(accessToken: string): Promise<Map<string, LeavePeriod[]>> {
    const url = this.config.absenceReportUrl as string;
    const rows = this.reportRows(
      await this.http.json<unknown>(url, { headers: { Authorization: `Bearer ${accessToken}` } })
    );
    const byEmployee = new Map<string, LeavePeriod[]>();
    for (const row of rows) {
      const employeeId = this.text(row.employeeId);
      const startDate = this.date(row.startDate);
      const endDate = this.date(row.endDate) ?? startDate;
      if (!employeeId || !startDate || !endDate || startDate > endDate) continue;
      const hoursPerDay = this.number(row.hoursPerDay);
      const period: LeavePeriod = {
        startDate,
        endDate,
        kind: this.text(row.status).toUpperCase() === 'TENTATIVE' ? 'TENTATIVE' : 'APPROVED',
        ...(hoursPerDay !== undefined && hoursPerDay > 0 && hoursPerDay <= 24 ? { hoursPerDay } : {})
      };
      byEmployee.set(employeeId, [...(byEmployee.get(employeeId) ?? []), period]);
    }
    return byEmployee;
  }

  private async fetchAccessToken(): Promise<string> {
    const credentials = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64');
    const payload = await this.http.json<{ access_token?: unknown }>(this.config.tokenUrl, {
      method: 'POST',
      idempotent: true,
      headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials'
    });
    if (typeof payload.access_token !== 'string')
      throw new Error('Workday authentication response did not include access_token.');
    return payload.access_token;
  }

  private reportRows(payload: unknown): ReportRow[] {
    if (Array.isArray(payload)) return payload as ReportRow[];
    if (!payload || typeof payload !== 'object') return [];
    const report = payload as { Report_Entry?: unknown; data?: unknown };
    if (Array.isArray(report.Report_Entry)) return report.Report_Entry as ReportRow[];
    if (Array.isArray(report.data)) return report.data as ReportRow[];
    return [];
  }

  private toEmployee(row: ReportRow, index: number, absences: Map<string, LeavePeriod[]>): Employee {
    const id = this.required(row.employeeId, `employeeId in Workday row ${index + 1}`);
    const fte = this.number(row.fte);
    const email = this.text(row.email);
    const jira = this.text(row.jiraAccountId);
    const entra = this.text(row.entraObjectId);
    const leave = absences.get(id);
    const employee: Employee = {
      id,
      name: this.required(row.employeeName, `employeeName for ${id}`),
      teamId: this.required(row.teamId, `teamId for ${id}`),
      role: this.text(row.role) || 'Unknown',
      skills: this.toSkills(row.skills),
      ...(fte !== undefined && fte > 0 && fte <= 1 ? { fte } : {}),
      ...(this.text(row.location) ? { location: this.text(row.location) } : {}),
      ...(this.text(row.managerId) ? { managerId: this.text(row.managerId) } : {}),
      ...(email || jira || entra
        ? { externalIds: { ...(jira ? { jira } : {}), ...(entra ? { entra } : {}), ...(email ? { email } : {}) } }
        : {}),
      ...(leave ? { leavePeriods: leave } : {})
    };
    if (this.config.capacityMode === 'calendar') return employee;
    return {
      ...employee,
      capacityHours: this.number(row.capacityHours) ?? this.config.defaultCapacityHours ?? 160,
      unavailableHours: this.number(row.unavailableHours) ?? 0,
      committedHours: this.number(row.committedHours) ?? 0
    };
  }

  private toSkills(value: unknown): SkillProfile[] {
    const items = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value.split(',').map((item) => item.trim())
        : [];
    return items.map((item) => this.toSkill(item)).filter((skill): skill is SkillProfile => Boolean(skill));
  }

  private toSkill(value: unknown): SkillProfile | undefined {
    if (typeof value === 'string') {
      const [name, level, years] = value.split('|').map((item) => item.trim());
      if (!name) return undefined;
      return { name, level: this.level(level), yearsExperience: this.number(years) ?? 0, source: 'WORKDAY' };
    }
    if (!value || typeof value !== 'object') return undefined;
    const skill = value as Record<string, unknown>;
    const name = this.text(skill.name);
    if (!name) return undefined;
    const validatedDate = this.date(skill.validatedDate);
    return {
      name,
      level: this.level(this.text(skill.level)),
      yearsExperience: this.number(skill.yearsExperience) ?? 0,
      source: validatedDate ? 'MANAGER_VALIDATED' : 'WORKDAY',
      ...(validatedDate ? { validatedDate } : {})
    };
  }

  private level(value?: string): SkillLevel {
    const normalized = value?.toUpperCase();
    return normalized === 'BEGINNER' ||
      normalized === 'INTERMEDIATE' ||
      normalized === 'ADVANCED' ||
      normalized === 'EXPERT'
      ? normalized
      : 'INTERMEDIATE';
  }

  private required(value: unknown, field: string): string {
    const result = this.text(value);
    if (!result) throw new Error(`Missing ${field}.`);
    return result;
  }

  private text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  private date(value: unknown): string | undefined {
    const text = this.text(value);
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : undefined;
  }

  private number(value: unknown): number | undefined {
    const result =
      typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
    return Number.isFinite(result) ? result : undefined;
  }
}
