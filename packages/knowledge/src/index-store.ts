import type pg from 'pg';
import { toVectorLiteral, withTeam } from '@planner/data';
import type { Chunk } from './chunking.js';
import { cosine, tokenize } from './embeddings.js';

export interface KnowledgeDocument {
  teamId: string;
  source: 'SHAREPOINT' | 'CONFLUENCE' | 'REPOSITORY' | 'JIRA';
  sourceId: string;
  title: string;
  url?: string;
  /** Principal ids allowed to read; empty means visible to the whole team. */
  acl: string[];
  contentHash: string;
}

export interface IndexedChunk extends Chunk {
  embedding: number[];
}

export interface ScoredChunk {
  documentKey: string;
  title: string;
  url?: string;
  source: KnowledgeDocument['source'];
  heading: string;
  content: string;
  score: number;
}

export interface SearchParams {
  teamId: string;
  query: string;
  embedding: number[];
  principalIds: string[];
  top: number;
}

export interface KnowledgeIndex {
  documentHash(teamId: string, source: string, sourceId: string): Promise<string | undefined>;
  upsert(document: KnowledgeDocument, chunks: IndexedChunk[]): Promise<void>;
  remove(teamId: string, source: string, sourceId: string): Promise<void>;
  hybridSearch(params: SearchParams): Promise<ScoredChunk[]>;
}

const RRF_K = 60;
const CANDIDATES = 20;

/** Reciprocal rank fusion of several ranked lists (keyed by chunk id). */
export function reciprocalRankFusion<T>(
  lists: { key: (item: T) => string; items: T[] }[]
): { item: T; score: number }[] {
  const scores = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.items.forEach((item, rank) => {
      const key = list.key(item);
      const entry = scores.get(key) ?? { item, score: 0 };
      entry.score += 1 / (RRF_K + rank + 1);
      scores.set(key, entry);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score);
}

const visible = (acl: string[], principalIds: string[]) =>
  !acl.length || acl.some((entry) => principalIds.includes(entry));
const documentKey = (document: Pick<KnowledgeDocument, 'source' | 'sourceId'>) =>
  `${document.source}:${document.sourceId}`;

export class MemoryKnowledgeIndex implements KnowledgeIndex {
  private readonly documents = new Map<string, { document: KnowledgeDocument; chunks: IndexedChunk[] }>();

  private key(teamId: string, source: string, sourceId: string) {
    return `${teamId}|${source}|${sourceId}`;
  }

  async documentHash(teamId: string, source: string, sourceId: string) {
    return this.documents.get(this.key(teamId, source, sourceId))?.document.contentHash;
  }

  async upsert(document: KnowledgeDocument, chunks: IndexedChunk[]) {
    this.documents.set(this.key(document.teamId, document.source, document.sourceId), { document, chunks });
  }

  async remove(teamId: string, source: string, sourceId: string) {
    this.documents.delete(this.key(teamId, source, sourceId));
  }

  async hybridSearch({ teamId, query, embedding, principalIds, top }: SearchParams): Promise<ScoredChunk[]> {
    const candidates = [...this.documents.values()]
      .filter(({ document }) => document.teamId === teamId && visible(document.acl, principalIds))
      .flatMap(({ document, chunks }) =>
        chunks.map((chunk) => ({
          id: `${documentKey(document)}#${chunk.ordinal}`,
          chunk: {
            documentKey: documentKey(document),
            title: document.title,
            url: document.url,
            source: document.source,
            heading: chunk.heading,
            content: chunk.content,
            score: 0
          },
          embedding: chunk.embedding,
          tokens: new Set(tokenize(`${chunk.heading} ${chunk.content}`))
        }))
      );
    const terms = tokenize(query);
    const vectorRanked = [...candidates]
      .sort((a, b) => cosine(b.embedding, embedding) - cosine(a.embedding, embedding))
      .slice(0, CANDIDATES);
    const textRanked = candidates
      .map((candidate) => ({ candidate, hits: terms.filter((term) => candidate.tokens.has(term)).length }))
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, CANDIDATES)
      .map((entry) => entry.candidate);
    return reciprocalRankFusion([
      { key: (item: (typeof candidates)[number]) => item.id, items: vectorRanked },
      { key: (item: (typeof candidates)[number]) => item.id, items: textRanked }
    ])
      .slice(0, top)
      .map(({ item, score }) => ({ ...item.chunk, score }));
  }
}

interface ChunkRow {
  id: string;
  title: string;
  url: string | null;
  source: KnowledgeDocument['source'];
  source_id: string;
  heading: string | null;
  content: string;
}

/** pgvector (HNSW, cosine) + PostgreSQL full-text search, fused with RRF; RLS scopes rows to the team. */
export class PostgresKnowledgeIndex implements KnowledgeIndex {
  constructor(private readonly pool: pg.Pool) {}

  async documentHash(teamId: string, source: string, sourceId: string) {
    return withTeam(this.pool, teamId, async (client) => {
      const result = await client.query<{ content_hash: string }>(
        'SELECT content_hash FROM knowledge_documents WHERE team_id = $1 AND source = $2 AND source_id = $3',
        [teamId, source, sourceId]
      );
      return result.rows[0]?.content_hash;
    });
  }

  async upsert(document: KnowledgeDocument, chunks: IndexedChunk[]) {
    await withTeam(this.pool, document.teamId, async (client) => {
      const saved = await client.query<{ id: string }>(
        `INSERT INTO knowledge_documents (team_id, source, source_id, title, url, acl, content_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (team_id, source, source_id) DO UPDATE
           SET title = EXCLUDED.title, url = EXCLUDED.url, acl = EXCLUDED.acl, content_hash = EXCLUDED.content_hash, updated_at = now()
         RETURNING id`,
        [
          document.teamId,
          document.source,
          document.sourceId,
          document.title,
          document.url ?? null,
          document.acl,
          document.contentHash
        ]
      );
      const documentId = saved.rows[0].id;
      await client.query('DELETE FROM knowledge_chunks WHERE document_id = $1', [documentId]);
      for (const chunk of chunks) {
        await client.query(
          'INSERT INTO knowledge_chunks (team_id, document_id, ordinal, heading, content, embedding) VALUES ($1, $2, $3, $4, $5, $6)',
          [document.teamId, documentId, chunk.ordinal, chunk.heading, chunk.content, toVectorLiteral(chunk.embedding)]
        );
      }
    });
  }

  async remove(teamId: string, source: string, sourceId: string) {
    await withTeam(this.pool, teamId, (client) =>
      client.query('DELETE FROM knowledge_documents WHERE team_id = $1 AND source = $2 AND source_id = $3', [
        teamId,
        source,
        sourceId
      ])
    );
  }

  async hybridSearch({ teamId, query, embedding, principalIds, top }: SearchParams): Promise<ScoredChunk[]> {
    return withTeam(this.pool, teamId, async (client) => {
      const select = `SELECT c.id, d.title, d.url, d.source, d.source_id, c.heading, c.content
        FROM knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id
        WHERE (cardinality(d.acl) = 0 OR d.acl && $2::text[])`;
      const vector = await client.query<ChunkRow>(`${select} ORDER BY c.embedding <=> $1 LIMIT ${CANDIDATES}`, [
        toVectorLiteral(embedding),
        principalIds
      ]);
      const text = await client.query<ChunkRow>(
        `${select} AND c.search @@ websearch_to_tsquery('english', $1)
         ORDER BY ts_rank_cd(c.search, websearch_to_tsquery('english', $1)) DESC LIMIT ${CANDIDATES}`,
        [query, principalIds]
      );
      return reciprocalRankFusion([
        { key: (row: ChunkRow) => String(row.id), items: vector.rows },
        { key: (row: ChunkRow) => String(row.id), items: text.rows }
      ])
        .slice(0, top)
        .map(({ item, score }) => ({
          documentKey: `${item.source}:${item.source_id}`,
          title: item.title,
          url: item.url ?? undefined,
          source: item.source,
          heading: item.heading ?? item.title,
          content: item.content,
          score
        }));
    });
  }
}

export interface AzureSearchConfig {
  endpoint: string;
  indexName: string;
  apiKey?: string;
  getToken?: () => Promise<string>;
  dimensions: number;
  fetchImpl?: typeof fetch;
}

const API_VERSION = '2024-07-01';
const safeKey = (value: string) => Buffer.from(value).toString('base64url');
const odataString = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Azure AI Search adapter: native hybrid (BM25 + HNSW vector) ranking with security-trimming filters. */
export class AzureAISearchIndex implements KnowledgeIndex {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: AzureSearchConfig) {
    this.fetchImpl = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async request<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) headers['api-key'] = this.config.apiKey;
    else if (this.config.getToken) headers.Authorization = `Bearer ${await this.config.getToken()}`;
    const url = new URL(`${path}${path.includes('?') ? '&' : '?'}api-version=${API_VERSION}`, this.config.endpoint);
    const response = await this.fetchImpl(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) throw new Error(`Azure AI Search ${method} ${path} failed (${response.status}).`);
    return (response.status === 204 ? {} : await response.json()) as T;
  }

  async ensureIndex(): Promise<void> {
    await this.request(
      `/indexes/${this.config.indexName}`,
      {
        name: this.config.indexName,
        fields: [
          { name: 'id', type: 'Edm.String', key: true, filterable: true },
          { name: 'teamId', type: 'Edm.String', filterable: true },
          { name: 'documentKey', type: 'Edm.String', filterable: true },
          { name: 'source', type: 'Edm.String', filterable: true },
          { name: 'title', type: 'Edm.String', searchable: true },
          { name: 'url', type: 'Edm.String' },
          { name: 'heading', type: 'Edm.String', searchable: true },
          { name: 'content', type: 'Edm.String', searchable: true },
          { name: 'acl', type: 'Collection(Edm.String)', filterable: true },
          { name: 'isPublic', type: 'Edm.Boolean', filterable: true },
          { name: 'contentHash', type: 'Edm.String', filterable: true },
          {
            name: 'embedding',
            type: 'Collection(Edm.Single)',
            searchable: true,
            dimensions: this.config.dimensions,
            vectorSearchProfile: 'default'
          }
        ],
        vectorSearch: {
          algorithms: [{ name: 'hnsw', kind: 'hnsw' }],
          profiles: [{ name: 'default', algorithm: 'hnsw' }]
        }
      },
      'PUT'
    );
  }

  async documentHash(teamId: string, source: string, sourceId: string) {
    const result = await this.request<{ value: { contentHash?: string }[] }>(
      `/indexes/${this.config.indexName}/docs/search`,
      {
        search: '*',
        filter: `teamId eq ${odataString(teamId)} and documentKey eq ${odataString(`${source}:${sourceId}`)}`,
        select: 'contentHash',
        top: 1
      }
    );
    return result.value[0]?.contentHash;
  }

  async upsert(document: KnowledgeDocument, chunks: IndexedChunk[]) {
    await this.remove(document.teamId, document.source, document.sourceId);
    const key = documentKey(document);
    await this.request(`/indexes/${this.config.indexName}/docs/index`, {
      value: chunks.map((chunk) => ({
        '@search.action': 'mergeOrUpload',
        id: safeKey(`${document.teamId}|${key}#${chunk.ordinal}`),
        teamId: document.teamId,
        documentKey: key,
        source: document.source,
        title: document.title,
        url: document.url,
        heading: chunk.heading,
        content: chunk.content,
        acl: document.acl,
        isPublic: document.acl.length === 0,
        contentHash: document.contentHash,
        embedding: chunk.embedding
      }))
    });
  }

  async remove(teamId: string, source: string, sourceId: string) {
    const existing = await this.request<{ value: { id: string }[] }>(`/indexes/${this.config.indexName}/docs/search`, {
      search: '*',
      filter: `teamId eq ${odataString(teamId)} and documentKey eq ${odataString(`${source}:${sourceId}`)}`,
      select: 'id',
      top: 1000
    });
    if (!existing.value.length) return;
    await this.request(`/indexes/${this.config.indexName}/docs/index`, {
      value: existing.value.map((entry) => ({ '@search.action': 'delete', id: entry.id }))
    });
  }

  async hybridSearch({ teamId, query, embedding, principalIds, top }: SearchParams): Promise<ScoredChunk[]> {
    const trimming = principalIds.length
      ? ` and (isPublic eq true or acl/any(entry: search.in(entry, ${odataString(principalIds.join(','))}, ',')))`
      : ' and isPublic eq true';
    const result = await this.request<{
      value: {
        '@search.score': number;
        documentKey: string;
        title: string;
        url?: string;
        source: KnowledgeDocument['source'];
        heading: string;
        content: string;
      }[];
    }>(`/indexes/${this.config.indexName}/docs/search`, {
      search: query,
      vectorQueries: [{ kind: 'vector', vector: embedding, k: CANDIDATES, fields: 'embedding' }],
      filter: `teamId eq ${odataString(teamId)}${trimming}`,
      select: 'documentKey,title,url,source,heading,content',
      top
    });
    return result.value.map((entry) => ({
      documentKey: entry.documentKey,
      title: entry.title,
      url: entry.url,
      source: entry.source,
      heading: entry.heading,
      content: entry.content,
      score: entry['@search.score']
    }));
  }
}
