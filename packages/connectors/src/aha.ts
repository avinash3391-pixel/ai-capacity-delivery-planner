import type { PortfolioItem, Priority } from '@planner/domain';
import { HttpError, ResilientHttpClient } from './http.js';
import type { PortfolioProvider } from './interfaces.js';

export interface AhaProviderConfig {
  baseUrl: string;
  token: string;
  jiraIntegrationField?: string;
  priorityCustomField?: string;
  query?: string;
  /** v3 is preferred; v1 is used when v3 rejects the request (unsupported fields or endpoint). */
  apiVersion?: 'v3' | 'v1';
  userAgent?: string;
  timeoutMs?: number;
  http?: ResilientHttpClient;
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
  integration_fields?: AhaField[] | Record<string, unknown>;
  custom_fields?: AhaField[] | Record<string, unknown>;
}

const toFieldList = (fields: AhaFeature['custom_fields']): AhaField[] =>
  Array.isArray(fields) ? fields : Object.entries(fields ?? {}).map(([key, value]) => ({ key, value }));

export class AhaProvider implements PortfolioProvider {
  private readonly http: ResilientHttpClient;
  lastApiVersion?: 'v3' | 'v1';

  constructor(private readonly config: AhaProviderConfig) {
    // Aha! asks for a User-Agent with contact details and limits accounts to 300 requests/min and 20/s.
    this.http =
      config.http ??
      new ResilientHttpClient({
        service: 'Aha!',
        userAgent: config.userAgent,
        timeoutMs: config.timeoutMs,
        maxRetries: 4
      });
  }

  async getPortfolioItems(): Promise<PortfolioItem[]> {
    let features: AhaFeature[];
    if (this.config.apiVersion === 'v3') {
      try {
        features = await this.fetchV3();
        this.lastApiVersion = 'v3';
      } catch (error) {
        if (!(error instanceof HttpError) || ![400, 404, 422].includes(error.status)) throw error;
        features = await this.fetchV1();
        this.lastApiVersion = 'v1';
      }
    } else {
      features = await this.fetchV1();
      this.lastApiVersion = 'v1';
    }
    return features.map((feature, index) => {
      const id = feature.reference_num?.trim();
      if (!id) throw new Error(`Aha! feature ${index + 1} does not include reference_num.`);
      return {
        id,
        name: feature.name?.trim() || id,
        priority: this.priority(feature),
        jiraIssueId: this.jiraIssueId(toFieldList(feature.integration_fields)),
        targetDate: feature.due_date ?? feature.release?.release_date,
        source: { system: 'AHA', recordId: id, kind: 'ACTUAL' }
      };
    });
  }

  private headers() {
    return { Authorization: `Bearer ${this.config.token}` };
  }

  private async fetchV3(): Promise<AhaFeature[]> {
    const features: AhaFeature[] = [];
    let after: string | undefined;
    do {
      const url = new URL('/api/v3/features', this.config.baseUrl);
      url.searchParams.set('per_page', '200');
      url.searchParams.set(
        'fields',
        'default,reference_num,name,due_date,release[release_date],integration_fields,custom_fields'
      );
      if (this.config.query) url.searchParams.set('filter.contains[name]', this.config.query);
      if (after) url.searchParams.set('after', after);
      const page = await this.http.json<{
        records?: AhaFeature[];
        pagination?: { has_more?: boolean; next_cursor?: string | null };
      }>(url, { headers: this.headers() });
      if (!Array.isArray(page.records))
        throw new HttpError('Aha!', 422, 'Aha! v3 response did not include records.', false);
      features.push(...page.records);
      after = page.pagination?.has_more ? (page.pagination.next_cursor ?? undefined) : undefined;
    } while (after);
    return features;
  }

  private async fetchV1(): Promise<AhaFeature[]> {
    const features: AhaFeature[] = [];
    let page = 1;
    let totalPages: number;
    do {
      const url = new URL('/api/v1/features', this.config.baseUrl);
      url.searchParams.set('page', String(page));
      url.searchParams.set('per_page', '200');
      if (this.config.query) url.searchParams.set('q', this.config.query);
      const payload = await this.http.json<{
        features?: AhaFeature[];
        pagination?: { current_page?: number; total_pages?: number };
      }>(url, { headers: this.headers() });
      features.push(...(payload.features ?? []));
      totalPages = payload.pagination?.total_pages ?? page;
      page = (payload.pagination?.current_page ?? page) + 1;
    } while (page <= totalPages);
    return features;
  }

  private jiraIssueId(fields: AhaField[]): string | undefined {
    const configured = this.config.jiraIntegrationField?.toLowerCase();
    const preferred = fields.find((field) => {
      const name = (field.key ?? field.name)?.toLowerCase();
      return configured ? name === configured : name === 'key';
    });
    const preferredValue = this.text(preferred?.value);
    if (preferredValue) return preferredValue;
    for (const field of fields) {
      const match = this.text(field.value).match(/\b[A-Z][A-Z0-9]+-\d+\b/i);
      if (match) return match[0].toUpperCase();
    }
    return undefined;
  }

  private priority(feature: AhaFeature): Priority | undefined {
    const configured = this.config.priorityCustomField?.toLowerCase();
    if (!configured) return undefined;
    const field = toFieldList(feature.custom_fields).find(
      (item) => (item.key ?? item.name)?.toLowerCase() === configured
    );
    const value = this.text(field?.value).toUpperCase();
    if (!value) return undefined;
    if (value === 'CRITICAL' || value === 'HIGHEST') return 'CRITICAL';
    if (value === 'HIGH') return 'HIGH';
    if (value === 'LOW' || value === 'LOWEST') return 'LOW';
    return 'MEDIUM';
  }

  private text(value: unknown): string {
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
