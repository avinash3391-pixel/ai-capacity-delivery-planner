import type {
  Dependency,
  Employee,
  PortfolioItem,
  Priority,
  SkillLevel,
  SkillProfile,
  WorkItem,
  WorkStatus
} from '@planner/domain';
import type { AvailabilityProvider, PortfolioProvider, SkillProvider, WorkProvider } from './interfaces.js';

/**
 * Placeholders for real enterprise integrations.
 * Keep credentials outside source control and load them from environment variables / Key Vault.
 */
export interface JiraProviderConfig {
  baseUrl: string;
  token: string;
  email?: string;
  jql: string;
  requiredSkillsField?: string;
  targetDateField?: string;
  sprintField?: string;
  carryOverField?: string;
}

interface JiraIssue {
  key: string;
  fields: Record<string, unknown> & {
    summary?: string;
    issuetype?: { name?: string };
    priority?: { name?: string };
    status?: { name?: string; statusCategory?: { key?: string } };
    assignee?: { accountId?: string; displayName?: string };
    duedate?: string;
    timetracking?: { originalEstimateSeconds?: number; remainingEstimateSeconds?: number };
    issuelinks?: Array<{
      type?: { name?: string };
      inwardIssue?: { key: string; fields?: { summary?: string; duedate?: string; status?: { name?: string } } };
      outwardIssue?: { key: string; fields?: { summary?: string; duedate?: string; status?: { name?: string } } };
    }>;
  };
}

interface JiraSearchResponse {
  issues?: JiraIssue[];
  isLast?: boolean;
  nextPageToken?: string;
}

export class JiraProvider implements WorkProvider {
  private issuesPromise?: Promise<JiraIssue[]>;

  constructor(private readonly config: JiraProviderConfig) {}

  async getWorkItems(): Promise<WorkItem[]> {
    const issues = await this.getIssues();
    return issues.map((issue) => this.toWorkItem(issue));
  }

  async getDependencies(): Promise<Dependency[]> {
    const issues = await this.getIssues();
    const dependencies = new Map<string, Dependency>();

    for (const issue of issues) {
      for (const link of issue.fields.issuelinks ?? []) {
        if (link.type?.name?.toLowerCase() !== 'blocks' || !link.inwardIssue) continue;
        const linkedIssue = link.inwardIssue;
        dependencies.set(linkedIssue.key, {
          id: linkedIssue.key,
          name: linkedIssue.fields?.summary ?? linkedIssue.key,
          ownerTeam: linkedIssue.key.split('-')[0],
          requiredDate: this.getTargetDate(issue.fields),
          forecastDate: linkedIssue.fields?.duedate ?? this.getTargetDate(issue.fields),
          status: this.toDependencyStatus(linkedIssue.fields?.status?.name)
        });
      }
    }

    return [...dependencies.values()];
  }

  private async getIssues(): Promise<JiraIssue[]> {
    this.issuesPromise ??= this.fetchIssues();
    return this.issuesPromise;
  }

  private async fetchIssues(): Promise<JiraIssue[]> {
    const issues: JiraIssue[] = [];
    let nextPageToken: string | undefined;

    do {
      const response = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/rest/api/3/search/jql`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: this.authorizationHeader(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          jql: this.config.jql,
          fields: this.requestedFields(),
          maxResults: 100,
          nextPageToken
        })
      });

      if (!response.ok) {
        const details = (await response.text()).slice(0, 500);
        throw new Error(`Jira request failed (${response.status} ${response.statusText}): ${details}`);
      }

      const page = (await response.json()) as JiraSearchResponse;
      issues.push(...(page.issues ?? []));
      nextPageToken = page.isLast === false ? page.nextPageToken : undefined;
    } while (nextPageToken);

    return issues;
  }

  private authorizationHeader(): string {
    return this.config.email
      ? `Basic ${Buffer.from(`${this.config.email}:${this.config.token}`).toString('base64')}`
      : `Bearer ${this.config.token}`;
  }

  private requestedFields(): string[] {
    return [
      'summary',
      'description',
      'issuetype',
      'priority',
      'status',
      'assignee',
      'duedate',
      'timetracking',
      'issuelinks',
      ...(this.config.requiredSkillsField ? [this.config.requiredSkillsField] : []),
      ...(this.config.targetDateField ? [this.config.targetDateField] : []),
      ...(this.config.sprintField ? [this.config.sprintField] : []),
      ...(this.config.carryOverField ? [this.config.carryOverField] : [])
    ];
  }

  private toWorkItem(issue: JiraIssue): WorkItem {
    const estimateSeconds = issue.fields.timetracking?.originalEstimateSeconds ?? 0;
    const remainingSeconds = issue.fields.timetracking?.remainingEstimateSeconds ?? estimateSeconds;
    return {
      id: issue.key,
      title: issue.fields.summary ?? issue.key,
      description: this.toPlainText(issue.fields.description),
      type: this.toWorkType(issue.fields.issuetype?.name),
      priority: this.toPriority(issue.fields.priority?.name),
      estimateHours: Math.round(estimateSeconds / 3600),
      remainingHours: Math.round(remainingSeconds / 3600),
      requiredSkills: this.toStringList(this.getCustomField(issue.fields, this.config.requiredSkillsField)),
      assignedEmployeeId: issue.fields.assignee?.accountId,
      assigneeName: issue.fields.assignee?.displayName,
      sprintName: this.toSprintName(this.getCustomField(issue.fields, this.config.sprintField)),
      isCarryOver: this.toBoolean(this.getCustomField(issue.fields, this.config.carryOverField)),
      targetDate: this.getTargetDate(issue.fields),
      status: this.toWorkStatus(issue.fields.status),
      dependencyIds: (issue.fields.issuelinks ?? []).flatMap((link) =>
        link.type?.name?.toLowerCase() === 'blocks' && link.inwardIssue ? [link.inwardIssue.key] : []
      )
    };
  }

  private getTargetDate(fields: JiraIssue['fields']): string {
    const customDate = this.getCustomField(fields, this.config.targetDateField);
    return typeof customDate === 'string' ? customDate : (fields.duedate ?? 'unknown');
  }

  private getCustomField(fields: JiraIssue['fields'], name?: string): unknown {
    return name ? fields[name] : undefined;
  }

  private toStringList(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.map((item) => (typeof item === 'string' ? item : this.objectLabel(item))).filter(Boolean);
    }
    if (typeof value === 'string')
      return value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    const label = this.objectLabel(value);
    return label ? [label] : [];
  }

  private objectLabel(value: unknown): string {
    if (!value || typeof value !== 'object') return '';
    const item = value as { value?: unknown; name?: unknown };
    return typeof item.value === 'string' ? item.value : typeof item.name === 'string' ? item.name : '';
  }

  private toPlainText(value: unknown): string | undefined {
    if (typeof value === 'string') return value.trim() || undefined;
    if (!value || typeof value !== 'object') return undefined;

    const textParts: string[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(visit);
      } else if (node && typeof node === 'object') {
        const record = node as { text?: unknown; content?: unknown };
        if (typeof record.text === 'string') textParts.push(record.text);
        if (record.content) visit(record.content);
      }
    };
    visit(value);
    return textParts.join(' ').replace(/\s+/g, ' ').trim() || undefined;
  }

  private toSprintName(value: unknown): string | undefined {
    const values = Array.isArray(value) ? [...value] : [value];
    for (const sprint of values.reverse()) {
      if (typeof sprint === 'string' && sprint.trim()) return sprint.trim();
      if (sprint && typeof sprint === 'object') {
        const record = sprint as { name?: unknown; value?: unknown };
        if (typeof record.name === 'string' && record.name.trim()) return record.name.trim();
        if (typeof record.value === 'string' && record.value.trim()) return record.value.trim();
      }
    }
    return undefined;
  }

  private toBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (['yes', 'true', '1', 'carried over', 'carry-over'].includes(normalized)) return true;
      if (['no', 'false', '0'].includes(normalized)) return false;
    }
    if (value && typeof value === 'object') {
      const record = value as { value?: unknown; name?: unknown };
      return this.toBoolean(record.value ?? record.name);
    }
    return undefined;
  }

  private toWorkType(value?: string): WorkItem['type'] {
    const normalized = value?.toUpperCase();
    if (normalized === 'INITIATIVE' || normalized === 'EPIC' || normalized === 'STORY' || normalized === 'BUG')
      return normalized;
    return 'TASK';
  }

  private toPriority(value?: string): Priority {
    const normalized = value?.toUpperCase();
    if (normalized === 'CRITICAL' || normalized === 'HIGHEST') return 'CRITICAL';
    if (normalized === 'HIGH') return 'HIGH';
    if (normalized === 'LOW' || normalized === 'LOWEST') return 'LOW';
    return 'MEDIUM';
  }

  private toWorkStatus(status?: { name?: string; statusCategory?: { key?: string } }): WorkStatus {
    const category = status?.statusCategory?.key?.toLowerCase();
    const name = status?.name?.toLowerCase() ?? '';
    if (category === 'done') return 'DONE';
    if (name.includes('block')) return 'BLOCKED';
    if (category === 'indeterminate') return 'IN_PROGRESS';
    return 'NOT_STARTED';
  }

  private toDependencyStatus(status?: string): Dependency['status'] {
    const normalized = status?.toLowerCase() ?? '';
    if (normalized.includes('done') || normalized.includes('closed') || normalized.includes('resolved')) return 'DONE';
    if (normalized.includes('risk') || normalized.includes('block')) return 'AT_RISK';
    return 'ON_TRACK';
  }
}

export interface WorkdayProviderConfig {
  tokenUrl: string;
  reportUrl: string;
  clientId: string;
  clientSecret: string;
  defaultCapacityHours?: number;
}

interface WorkdayReportRow {
  employeeId?: unknown;
  employeeName?: unknown;
  teamId?: unknown;
  role?: unknown;
  capacityHours?: unknown;
  unavailableHours?: unknown;
  committedHours?: unknown;
  skills?: unknown;
}

export class WorkdayProvider implements SkillProvider, AvailabilityProvider {
  private employeesPromise?: Promise<Employee[]>;

  constructor(private readonly config: WorkdayProviderConfig) {}

  async getEmployees(): Promise<Employee[]> {
    return structuredClone(await this.getEmployeesFromReport());
  }

  async getEmployeesWithAvailability(): Promise<Employee[]> {
    return this.getEmployees();
  }

  private async getEmployeesFromReport(): Promise<Employee[]> {
    this.employeesPromise ??= this.fetchEmployees();
    return this.employeesPromise;
  }

  private async fetchEmployees(): Promise<Employee[]> {
    const accessToken = await this.fetchAccessToken();
    const response = await fetch(this.config.reportUrl, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      const details = (await response.text()).slice(0, 500);
      throw new Error(`Workday report request failed (${response.status} ${response.statusText}): ${details}`);
    }

    const payload = (await response.json()) as unknown;
    const rows = this.getReportRows(payload);
    if (!rows.length) throw new Error('Workday report returned no employee rows.');
    return rows.map((row, index) => this.toEmployee(row, index));
  }

  private async fetchAccessToken(): Promise<string> {
    const credentials = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64');
    const response = await fetch(this.config.tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });

    if (!response.ok) {
      const details = (await response.text()).slice(0, 500);
      throw new Error(`Workday authentication failed (${response.status} ${response.statusText}): ${details}`);
    }

    const payload = (await response.json()) as { access_token?: unknown };
    if (typeof payload.access_token !== 'string')
      throw new Error('Workday authentication response did not include access_token.');
    return payload.access_token;
  }

  private getReportRows(payload: unknown): WorkdayReportRow[] {
    if (Array.isArray(payload)) return payload as WorkdayReportRow[];
    if (!payload || typeof payload !== 'object') return [];
    const report = payload as { Report_Entry?: unknown; data?: unknown };
    if (Array.isArray(report.Report_Entry)) return report.Report_Entry as WorkdayReportRow[];
    if (Array.isArray(report.data)) return report.data as WorkdayReportRow[];
    return [];
  }

  private toEmployee(row: WorkdayReportRow, index: number): Employee {
    const id = this.requiredString(row.employeeId, `employeeId in Workday row ${index + 1}`);
    return {
      id,
      name: this.requiredString(row.employeeName, `employeeName for ${id}`),
      teamId: this.requiredString(row.teamId, `teamId for ${id}`),
      role: this.stringValue(row.role) || 'Unknown',
      capacityHours: this.numberValue(row.capacityHours, this.config.defaultCapacityHours ?? 160),
      unavailableHours: this.numberValue(row.unavailableHours, 0),
      committedHours: this.numberValue(row.committedHours, 0),
      skills: this.toSkills(row.skills)
    };
  }

  private toSkills(value: unknown): SkillProfile[] {
    if (Array.isArray(value))
      return value.map((item) => this.toSkill(item)).filter((skill): skill is SkillProfile => Boolean(skill));
    if (typeof value !== 'string') return [];
    return value
      .split(',')
      .map((item) => this.toSkill(item.trim()))
      .filter((skill): skill is SkillProfile => Boolean(skill));
  }

  private toSkill(value: unknown): SkillProfile | undefined {
    if (typeof value === 'string') {
      const [name, level, years] = value.split('|').map((item) => item.trim());
      if (!name) return undefined;
      return { name, level: this.toSkillLevel(level), yearsExperience: this.numberValue(years, 0), source: 'WORKDAY' };
    }
    if (!value || typeof value !== 'object') return undefined;
    const skill = value as { name?: unknown; level?: unknown; yearsExperience?: unknown };
    const name = this.stringValue(skill.name);
    if (!name) return undefined;
    return {
      name,
      level: this.toSkillLevel(this.stringValue(skill.level)),
      yearsExperience: this.numberValue(skill.yearsExperience, 0),
      source: 'WORKDAY'
    };
  }

  private toSkillLevel(value?: string): SkillLevel {
    const normalized = value?.toUpperCase();
    if (
      normalized === 'BEGINNER' ||
      normalized === 'INTERMEDIATE' ||
      normalized === 'ADVANCED' ||
      normalized === 'EXPERT'
    ) {
      return normalized;
    }
    return 'INTERMEDIATE';
  }

  private requiredString(value: unknown, field: string): string {
    const result = this.stringValue(value);
    if (!result) throw new Error(`Missing ${field}.`);
    return result;
  }

  private stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  private numberValue(value: unknown, fallback: number): number {
    const result = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
    return Number.isFinite(result) ? result : fallback;
  }
}

export interface AhaProviderConfig {
  baseUrl: string;
  token: string;
  jiraIntegrationField?: string;
  priorityCustomField?: string;
  query?: string;
}

interface AhaField {
  key?: string;
  name?: string;
  value?: unknown;
}

interface AhaFeature {
  reference_num?: string;
  name?: string;
  due_date?: string;
  release?: { release_date?: string };
  integration_fields?: AhaField[];
  custom_fields?: AhaField[];
}

interface AhaFeatureResponse {
  features?: AhaFeature[];
  pagination?: { current_page?: number; total_pages?: number };
}

export class AhaProvider implements PortfolioProvider {
  constructor(private readonly config: AhaProviderConfig) {}

  async getPortfolioItems(): Promise<PortfolioItem[]> {
    const features = await this.fetchFeatures();
    return features.map((feature, index) => {
      const id = feature.reference_num?.trim();
      if (!id) throw new Error(`Aha! feature ${index + 1} does not include reference_num.`);
      return {
        id,
        name: feature.name?.trim() || id,
        priority: this.getPriority(feature),
        jiraIssueId: this.getJiraIssueId(feature.integration_fields),
        targetDate: feature.due_date ?? feature.release?.release_date
      };
    });
  }

  private async fetchFeatures(): Promise<AhaFeature[]> {
    const features: AhaFeature[] = [];
    let page = 1;
    let totalPages: number;

    do {
      const url = new URL('/api/v1/features', this.config.baseUrl);
      url.searchParams.set('page', String(page));
      url.searchParams.set('per_page', '200');
      if (this.config.query) url.searchParams.set('q', this.config.query);
      const response = await fetch(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${this.config.token}` }
      });

      if (!response.ok) {
        const details = (await response.text()).slice(0, 500);
        throw new Error(`Aha! request failed (${response.status} ${response.statusText}): ${details}`);
      }

      const payload = (await response.json()) as AhaFeatureResponse;
      features.push(...(payload.features ?? []));
      totalPages = payload.pagination?.total_pages ?? page;
      page = (payload.pagination?.current_page ?? page) + 1;
    } while (page <= totalPages);

    return features;
  }

  private getJiraIssueId(fields?: AhaField[]): string | undefined {
    const configuredName = this.config.jiraIntegrationField?.toLowerCase();
    const preferred = fields?.find((field) => {
      const name = (field.key ?? field.name)?.toLowerCase();
      return configuredName ? name === configuredName : name === 'key';
    });
    const preferredValue = this.stringValue(preferred?.value);
    if (preferredValue) return preferredValue;

    for (const field of fields ?? []) {
      const match = this.stringValue(field.value).match(/\b[A-Z][A-Z0-9]+-\d+\b/i);
      if (match) return match[0].toUpperCase();
    }
    return undefined;
  }

  private getPriority(feature: AhaFeature): Priority | undefined {
    const configuredName = this.config.priorityCustomField?.toLowerCase();
    if (!configuredName) return undefined;
    const field = feature.custom_fields?.find((item) => (item.key ?? item.name)?.toLowerCase() === configuredName);
    const rawValue = this.stringValue(field?.value);
    if (!rawValue) return undefined;
    const value = rawValue.toUpperCase();
    if (value === 'CRITICAL' || value === 'HIGHEST') return 'CRITICAL';
    if (value === 'HIGH') return 'HIGH';
    if (value === 'LOW' || value === 'LOWEST') return 'LOW';
    return 'MEDIUM';
  }

  private stringValue(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    const object = value as { value?: unknown; name?: unknown };
    return typeof object.value === 'string'
      ? object.value.trim()
      : typeof object.name === 'string'
        ? object.name.trim()
        : '';
  }
}
