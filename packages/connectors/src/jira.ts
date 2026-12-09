import type { CompletedWorkRecord, Dependency, Priority, Sprint, WorkItem, WorkStatus } from '@planner/domain';
import { ResilientHttpClient } from './http.js';
import type { WorkProvider } from './interfaces.js';

export interface JiraProviderConfig {
  baseUrl: string;
  token: string;
  email?: string;
  jql: string;
  requiredSkillsField?: string;
  targetDateField?: string;
  sprintField?: string;
  carryOverField?: string;
  storyPointsField?: string;
  boardId?: string;
  userAgent?: string;
  timeoutMs?: number;
  http?: ResilientHttpClient;
}

type LinkedIssue = { key: string; fields?: { summary?: string; duedate?: string; status?: { name?: string } } };

interface JiraIssue {
  key: string;
  fields: Record<string, unknown> & {
    summary?: string;
    issuetype?: { name?: string };
    priority?: { name?: string };
    status?: { name?: string; statusCategory?: { key?: string } };
    fixVersions?: { name?: string }[];
    labels?: string[];
    assignee?: { accountId?: string; displayName?: string; emailAddress?: string };
    parent?: { key?: string };
    duedate?: string;
    created?: string;
    resolutiondate?: string;
    statuscategorychangedate?: string;
    timetracking?: { originalEstimateSeconds?: number; remainingEstimateSeconds?: number; timeSpentSeconds?: number };
    issuelinks?: { type?: { name?: string }; inwardIssue?: LinkedIssue; outwardIssue?: LinkedIssue }[];
  };
  changelog?: {
    histories?: {
      created?: string;
      items?: { field?: string; fromString?: string | null; toString?: string | null }[];
    }[];
  };
}

interface JiraSearchResponse {
  issues?: JiraIssue[];
  isLast?: boolean;
  nextPageToken?: string;
}

interface JiraSprintResponse {
  values?: { name?: string; state?: string; startDate?: string; endDate?: string }[];
  isLast?: boolean;
}

const isoDay = (value?: string) => (value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : undefined);
const hours = (seconds?: number) => Math.round(((seconds ?? 0) / 3600) * 10) / 10;

export class JiraProvider implements WorkProvider {
  private issuesPromise?: Promise<JiraIssue[]>;
  private readonly http: ResilientHttpClient;

  constructor(private readonly config: JiraProviderConfig) {
    this.http =
      config.http ??
      new ResilientHttpClient({ service: 'Jira', userAgent: config.userAgent, timeoutMs: config.timeoutMs });
  }

  async getWorkItems(): Promise<WorkItem[]> {
    const issues = await this.getIssues();
    const keys = new Set(issues.map((issue) => issue.key));
    return issues.map((issue) => this.toWorkItem(issue, keys));
  }

  /** Blockers outside the fetched scope become external dependencies; in-scope blockers stay work-item links. */
  async getDependencies(): Promise<Dependency[]> {
    const issues = await this.getIssues();
    const keys = new Set(issues.map((issue) => issue.key));
    const dependencies = new Map<string, Dependency>();
    for (const issue of issues) {
      for (const blocker of this.blockers(issue)) {
        if (keys.has(blocker.key)) continue;
        dependencies.set(blocker.key, {
          id: blocker.key,
          name: blocker.fields?.summary ?? blocker.key,
          ownerTeam: blocker.key.split('-')[0],
          requiredDate: this.getTargetDate(issue.fields),
          forecastDate: blocker.fields?.duedate ?? 'unknown',
          status: this.toDependencyStatus(blocker.fields?.status?.name),
          source: { system: 'JIRA', recordId: blocker.key, kind: 'ACTUAL' }
        });
      }
    }
    return [...dependencies.values()];
  }

  /** Completed issues with both an original estimate and logged time, for estimate-error history. */
  async getCompletedWork(): Promise<CompletedWorkRecord[]> {
    const issues = await this.getIssues();
    return issues.flatMap((issue): CompletedWorkRecord[] => {
      const item = this.toWorkItem(issue, new Set());
      const estimate = hours(issue.fields.timetracking?.originalEstimateSeconds);
      const actual = hours(issue.fields.timetracking?.timeSpentSeconds);
      const completed = isoDay(issue.fields.resolutiondate);
      const started = item.startedDate ?? isoDay(issue.fields.created);
      if (item.status !== 'DONE' || estimate <= 0 || actual <= 0 || !completed || !started) return [];
      if (item.type === 'EPIC' || item.type === 'INITIATIVE') return [];
      return [
        {
          id: item.id,
          title: item.title,
          type: item.type,
          requiredSkills: item.requiredSkills,
          estimateHours: estimate,
          actualHours: actual,
          startedDate: started,
          completedDate: completed,
          assignedEmployeeId: item.assignedEmployeeId,
          sprintName: item.sprintName
        }
      ];
    });
  }

  async getSprints(): Promise<Sprint[]> {
    if (!this.config.boardId) return [];
    const sprints: Sprint[] = [];
    for (let startAt = 0; ; startAt += 50) {
      const url = new URL(
        `/rest/agile/1.0/board/${encodeURIComponent(this.config.boardId)}/sprint`,
        this.config.baseUrl
      );
      url.searchParams.set('state', 'active,closed,future');
      url.searchParams.set('startAt', String(startAt));
      const page = await this.http.json<JiraSprintResponse>(url, { headers: { Authorization: this.authorization() } });
      for (const sprint of page.values ?? []) {
        const startDate = isoDay(sprint.startDate);
        const endDate = isoDay(sprint.endDate);
        if (!sprint.name || !startDate || !endDate || startDate > endDate) continue;
        const state = sprint.state === 'active' ? 'ACTIVE' : sprint.state === 'closed' ? 'CLOSED' : 'FUTURE';
        sprints.push({ name: sprint.name, startDate, endDate, state });
      }
      if (page.isLast !== false || !page.values?.length) return sprints;
    }
  }

  private async getIssues(): Promise<JiraIssue[]> {
    this.issuesPromise ??= this.fetchIssues();
    return this.issuesPromise;
  }

  private async fetchIssues(): Promise<JiraIssue[]> {
    const issues: JiraIssue[] = [];
    let nextPageToken: string | undefined;
    do {
      const page = await this.http.json<JiraSearchResponse>(new URL('/rest/api/3/search/jql', this.config.baseUrl), {
        method: 'POST',
        idempotent: true,
        headers: { Authorization: this.authorization(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jql: this.config.jql,
          fields: this.requestedFields(),
          expand: 'changelog',
          maxResults: 100,
          nextPageToken
        })
      });
      issues.push(...(page.issues ?? []));
      nextPageToken = page.isLast === false ? page.nextPageToken : undefined;
    } while (nextPageToken);
    return issues;
  }

  private authorization(): string {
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
      'fixVersions',
      'labels',
      'assignee',
      'parent',
      'duedate',
      'created',
      'resolutiondate',
      'statuscategorychangedate',
      'timetracking',
      'issuelinks',
      ...[
        this.config.requiredSkillsField,
        this.config.targetDateField,
        this.config.sprintField,
        this.config.carryOverField,
        this.config.storyPointsField
      ].filter((field): field is string => Boolean(field))
    ];
  }

  /** "A blocks B" appears on B as an inward link and on A as an outward link of type Blocks. */
  private blockers(issue: JiraIssue): LinkedIssue[] {
    return (issue.fields.issuelinks ?? []).flatMap((link) =>
      link.type?.name?.toLowerCase() === 'blocks' && link.inwardIssue ? [link.inwardIssue] : []
    );
  }

  private toWorkItem(issue: JiraIssue, inScope: Set<string>): WorkItem {
    const tracking = issue.fields.timetracking;
    const estimate = hours(tracking?.originalEstimateSeconds);
    const blockers = this.blockers(issue).map((blocker) => blocker.key);
    const history = this.changelogFacts(issue);
    const carryOverFlag = this.toBoolean(this.field(issue, this.config.carryOverField));
    const storyPoints = Number(this.field(issue, this.config.storyPointsField));
    return {
      id: issue.key,
      title: issue.fields.summary ?? issue.key,
      description: this.toPlainText(issue.fields.description),
      type: this.toWorkType(issue.fields.issuetype?.name),
      priority: this.toPriority(issue.fields.priority?.name),
      estimateHours: estimate,
      remainingHours:
        tracking?.remainingEstimateSeconds !== undefined ? hours(tracking.remainingEstimateSeconds) : estimate,
      requiredSkills: this.toStringList(this.field(issue, this.config.requiredSkillsField)),
      assignedEmployeeId: issue.fields.assignee?.accountId,
      assigneeName: issue.fields.assignee?.displayName,
      parentWorkItemId: issue.fields.parent?.key,
      sprintName: this.toSprintName(this.field(issue, this.config.sprintField)),
      statusName: issue.fields.status?.name,
      fixVersions: issue.fields.fixVersions?.flatMap((version) => (version.name ? [version.name] : [])),
      labels: issue.fields.labels,
      isCarryOver: carryOverFlag ?? (history.carryOverCount > 0 ? true : undefined),
      carryOverCount: history.carryOverCount || undefined,
      storyPoints: Number.isFinite(storyPoints) && storyPoints >= 0 ? storyPoints : undefined,
      targetDate: this.getTargetDate(issue.fields),
      status: this.toWorkStatus(issue.fields.status),
      dependencyIds: blockers.filter((key) => !inScope.has(key)),
      blockedByWorkItemIds: blockers.filter((key) => inScope.has(key)).length
        ? blockers.filter((key) => inScope.has(key))
        : undefined,
      createdDate: isoDay(issue.fields.created),
      startedDate: history.startedDate,
      completedDate: isoDay(issue.fields.resolutiondate),
      statusChangedDate: isoDay(issue.fields.statuscategorychangedate),
      source: { system: 'JIRA', recordId: issue.key, kind: 'ACTUAL' }
    };
  }

  /** Sprint moves while unfinished count as carry-over; the first move to an in-progress status is the start date. */
  private changelogFacts(issue: JiraIssue): { carryOverCount: number; startedDate?: string } {
    let carryOverCount = 0;
    let startedDate: string | undefined;
    const histories = [...(issue.changelog?.histories ?? [])].sort((a, b) =>
      (a.created ?? '').localeCompare(b.created ?? '')
    );
    for (const entry of histories) {
      for (const item of entry.items ?? []) {
        if (item.field?.toLowerCase() === 'sprint' && item.fromString && item.toString) carryOverCount++;
        if (
          item.field?.toLowerCase() === 'status' &&
          !startedDate &&
          /progress|develop|review|test/i.test(item.toString ?? '')
        ) {
          startedDate = isoDay(entry.created);
        }
      }
    }
    return { carryOverCount, startedDate };
  }

  private getTargetDate(fields: JiraIssue['fields']): string {
    const customDate = this.config.targetDateField ? fields[this.config.targetDateField] : undefined;
    return isoDay(typeof customDate === 'string' ? customDate : undefined) ?? isoDay(fields.duedate) ?? 'unknown';
  }

  private field(issue: JiraIssue, name?: string): unknown {
    return name ? issue.fields[name] : undefined;
  }

  private toStringList(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.map((item) => (typeof item === 'string' ? item : this.objectLabel(item))).filter(Boolean);
    }
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    }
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
    const parts: string[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node && typeof node === 'object') {
        const record = node as { text?: unknown; content?: unknown };
        if (typeof record.text === 'string') parts.push(record.text);
        if (record.content) visit(record.content);
      }
    };
    visit(value);
    return parts.join(' ').replace(/\s+/g, ' ').trim() || undefined;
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

/** Approved write-back: adds a plain-text comment (Atlassian Document Format) to an issue. */
export class JiraCommentWriter {
  private readonly http: ResilientHttpClient;

  constructor(
    private readonly config: Pick<
      JiraProviderConfig,
      'baseUrl' | 'token' | 'email' | 'userAgent' | 'timeoutMs' | 'http'
    >
  ) {
    this.http =
      config.http ??
      new ResilientHttpClient({ service: 'Jira', userAgent: config.userAgent, timeoutMs: config.timeoutMs });
  }

  async addComment(issueKey: string, text: string): Promise<{ id: string }> {
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(issueKey)) throw new Error(`Invalid Jira issue key ${issueKey}.`);
    const authorization = this.config.email
      ? `Basic ${Buffer.from(`${this.config.email}:${this.config.token}`).toString('base64')}`
      : `Bearer ${this.config.token}`;
    const body = {
      body: {
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: text.slice(0, 2000) }] }]
      }
    };
    const result = await this.http.json<{ id?: string }>(
      new URL(`/rest/api/3/issue/${issueKey}/comment`, this.config.baseUrl),
      {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }
    );
    return { id: result.id ?? 'unknown' };
  }
}
