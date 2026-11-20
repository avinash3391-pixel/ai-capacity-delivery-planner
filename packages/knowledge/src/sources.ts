import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { TokenCredential } from '@azure/identity';
import { ResilientHttpClient } from '@planner/connectors';
import type { PlanningDataset } from '@planner/domain';
import { htmlToText } from './chunking.js';
import type { KnowledgeDocument } from './index-store.js';

export interface SourceDocument extends Omit<KnowledgeDocument, 'contentHash'> {
  text: string;
}

export interface KnowledgeSource {
  readonly name: string;
  /** Returns changed or all documents plus ids removed since the last run, when the source can tell. */
  pull(): Promise<{ documents: SourceDocument[]; removedSourceIds: string[] }>;
}

/** Markdown and ADRs from a repository folder. */
export class MarkdownRepositorySource implements KnowledgeSource {
  readonly name = 'REPOSITORY';

  constructor(
    private readonly root: string,
    private readonly teamId: string,
    private readonly baseUrl?: string
  ) {}

  async pull() {
    const documents: SourceDocument[] = [];
    const walk = async (folder: string): Promise<void> => {
      for (const entry of await readdir(folder)) {
        const path = join(folder, entry);
        if ((await stat(path)).isDirectory()) {
          if (!entry.startsWith('.') && entry !== 'node_modules') await walk(path);
        } else if (/\.mdx?$/i.test(entry)) {
          const text = await readFile(path, 'utf8');
          const sourceId = relative(this.root, path).replace(/\\/g, '/');
          const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? sourceId;
          documents.push({
            teamId: this.teamId,
            source: 'REPOSITORY',
            sourceId,
            title,
            url: this.baseUrl ? `${this.baseUrl.replace(/\/$/, '')}/${sourceId}` : undefined,
            acl: [],
            text
          });
        }
      }
    };
    await walk(this.root);
    return { documents, removedSourceIds: [] };
  }
}

export interface ConfluenceSourceConfig {
  baseUrl: string;
  email: string;
  token: string;
  spaceIds: string[];
  teamId: string;
  http?: ResilientHttpClient;
}

/** Confluence Cloud REST v2 pages (storage format) from the spaces configured for the team. */
export class ConfluenceSource implements KnowledgeSource {
  readonly name = 'CONFLUENCE';
  private readonly http: ResilientHttpClient;

  constructor(private readonly config: ConfluenceSourceConfig) {
    this.http = config.http ?? new ResilientHttpClient({ service: 'Confluence' });
  }

  async pull() {
    const documents: SourceDocument[] = [];
    const authorization = `Basic ${Buffer.from(`${this.config.email}:${this.config.token}`).toString('base64')}`;
    for (const spaceId of this.config.spaceIds) {
      let next: string | undefined =
        `/wiki/api/v2/spaces/${encodeURIComponent(spaceId)}/pages?body-format=storage&limit=50&status=current`;
      while (next) {
        const page: {
          results?: {
            id: string;
            title: string;
            body?: { storage?: { value?: string } };
            _links?: { webui?: string };
          }[];
          _links?: { next?: string; base?: string };
        } = await this.http.json(new URL(next, this.config.baseUrl), { headers: { Authorization: authorization } });
        for (const result of page.results ?? []) {
          documents.push({
            teamId: this.config.teamId,
            source: 'CONFLUENCE',
            sourceId: result.id,
            title: result.title,
            url: result._links?.webui
              ? new URL(`/wiki${result._links.webui}`, this.config.baseUrl).toString()
              : undefined,
            acl: [],
            text: `# ${result.title}\n\n${htmlToText(result.body?.storage?.value ?? '')}`
          });
        }
        next = page._links?.next;
      }
    }
    return { documents, removedSourceIds: [] };
  }
}

export interface SharePointSourceConfig {
  driveId: string;
  teamId: string;
  credential: TokenCredential;
  http?: ResilientHttpClient;
  /** Delta token from the previous run; the next one is exposed as `deltaLink` after pull(). */
  deltaLink?: string;
}

const READABLE = /\.(md|markdown|txt|html?)$/i;

/** SharePoint/OneDrive document library via Microsoft Graph delta, with item permissions mapped to ACL entries. */
export class SharePointSource implements KnowledgeSource {
  readonly name = 'SHAREPOINT';
  private readonly http: ResilientHttpClient;
  deltaLink?: string;

  constructor(private readonly config: SharePointSourceConfig) {
    this.http = config.http ?? new ResilientHttpClient({ service: 'Microsoft Graph' });
    this.deltaLink = config.deltaLink;
  }

  async pull() {
    const token = await this.config.credential.getToken('https://graph.microsoft.com/.default');
    if (!token) throw new Error('Microsoft Graph token could not be acquired.');
    const headers = { Authorization: `Bearer ${token.token}` };
    const documents: SourceDocument[] = [];
    const removedSourceIds: string[] = [];
    let next: string | undefined =
      this.deltaLink ?? `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(this.config.driveId)}/root/delta`;
    while (next) {
      const page: {
        value?: { id: string; name?: string; webUrl?: string; deleted?: unknown; file?: unknown }[];
        '@odata.nextLink'?: string;
        '@odata.deltaLink'?: string;
      } = await this.http.json(next, { headers });
      for (const item of page.value ?? []) {
        if (item.deleted) {
          removedSourceIds.push(item.id);
          continue;
        }
        if (!item.file || !item.name || !READABLE.test(item.name)) continue;
        const base = `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(this.config.driveId)}/items/${encodeURIComponent(item.id)}`;
        const content = await (await this.http.request(`${base}/content`, { headers })).text();
        const permissions = await this.http.json<{
          value?: {
            grantedToV2?: { user?: { id?: string }; group?: { id?: string } };
            grantedToIdentitiesV2?: { user?: { id?: string }; group?: { id?: string } }[];
          }[];
        }>(`${base}/permissions`, { headers });
        const acl = [
          ...new Set(
            (permissions.value ?? []).flatMap((permission) =>
              [permission.grantedToV2, ...(permission.grantedToIdentitiesV2 ?? [])].flatMap((identity) =>
                [identity?.user?.id, identity?.group?.id].filter((id): id is string => Boolean(id))
              )
            )
          )
        ];
        documents.push({
          teamId: this.config.teamId,
          source: 'SHAREPOINT',
          sourceId: item.id,
          title: item.name.replace(READABLE, ''),
          url: item.webUrl,
          acl,
          text: /\.html?$/i.test(item.name) ? htmlToText(content) : content
        });
      }
      next = page['@odata.nextLink'];
      if (page['@odata.deltaLink']) this.deltaLink = page['@odata.deltaLink'];
    }
    return { documents, removedSourceIds };
  }
}

/** Jira descriptions (and comments, when a fetcher is supplied) as searchable team context. */
export class JiraTextSource implements KnowledgeSource {
  readonly name = 'JIRA';

  constructor(
    private readonly dataset: () => Promise<PlanningDataset>,
    private readonly comments?: (issueKey: string) => Promise<string[]>
  ) {}

  async pull() {
    const dataset = await this.dataset();
    const documents: SourceDocument[] = [];
    for (const item of dataset.workItems) {
      const comments = this.comments ? await this.comments(item.id) : [];
      if (!item.description && !comments.length) continue;
      documents.push({
        teamId: dataset.teamId,
        source: 'JIRA',
        sourceId: item.id,
        title: `${item.id} ${item.title}`,
        acl: [],
        text: [
          `# ${item.id} ${item.title}`,
          item.description ?? '',
          ...comments.map((comment) => `## Comment\n${comment}`)
        ].join('\n\n')
      });
    }
    return { documents, removedSourceIds: [] };
  }
}
