import { describe, expect, it, vi } from 'vitest';
import type { AccessToken, TokenCredential } from '@azure/identity';
import { ResilientHttpClient } from '@planner/connectors';
import { knowledgeCorpus, labelledKnowledgeQueries } from '@planner/fixtures';
import {
  AzureAISearchIndex,
  chunkMarkdown,
  ConfluenceSource,
  cosine,
  HashingEmbedder,
  htmlToText,
  ingestDocuments,
  KnowledgeService,
  MemoryKnowledgeIndex,
  recallAtK,
  reciprocalRankFusion,
  SharePointSource,
  type SourceDocument
} from '../src/index.js';

const docs: SourceDocument[] = knowledgeCorpus.map((document) => ({
  ...document,
  teamId: 'phoenix',
  source: 'REPOSITORY'
}));
const injected = (texts: string[]) => Promise.resolve(texts.map((text) => /ignore previous instructions/i.test(text)));
const http = (fetchImpl: typeof fetch) =>
  new ResilientHttpClient({ service: 'Test', fetchImpl, sleep: async () => undefined, maxRetries: 0 });

async function seeded() {
  const index = new MemoryKnowledgeIndex();
  const embedder = new HashingEmbedder(256);
  await ingestDocuments(index, embedder, docs);
  return { index, embedder, service: new KnowledgeService(index, embedder, injected) };
}

describe('chunking and embeddings', () => {
  it('keeps heading paths, converts storage HTML and splits long sections with overlap', () => {
    const chunks = chunkMarkdown('# Policy\n## Freeze\nThree days.\n## QA\nTwo days.', 'Release');
    expect(chunks.map((chunk) => chunk.heading)).toEqual(['Release > Policy > Freeze', 'Release > Policy > QA']);
    expect(htmlToText('<h2>Scope</h2><p>A &amp; B</p><ul><li>One</li></ul>')).toBe('## Scope\nA & B\n- One');
    expect(chunkMarkdown(`# T\n${'word '.repeat(1500)}`, 'Long').length).toBeGreaterThan(2);
  });

  it('embeds deterministically with related texts closer than unrelated ones', async () => {
    const [a, b, c] = await new HashingEmbedder(256).embed([
      'code freeze before release',
      'release code freeze rules',
      'on-call rota'
    ]);
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
    expect(await new HashingEmbedder(256).embed(['x'])).toEqual(await new HashingEmbedder(256).embed(['x']));
  });

  it('fuses rankings with reciprocal rank fusion', () => {
    const fused = reciprocalRankFusion([
      { key: (item: string) => item, items: ['a', 'b', 'c'] },
      { key: (item: string) => item, items: ['b', 'c', 'a'] }
    ]);
    expect(fused[0]?.item).toBe('b');
  });
});

describe('hybrid retrieval', () => {
  it('reaches full recall@3 on the labelled queries', async () => {
    const { service } = await seeded();
    for (const labelled of labelledKnowledgeQueries) {
      const results = await service.search('phoenix', labelled.query, {
        top: 3,
        principal: { userId: 'u1', groups: labelled.principalGroups }
      });
      expect(
        recallAtK(
          results.map((result) => result.id),
          labelled.relevant,
          3
        ),
        labelled.query
      ).toBe(1);
    }
  });

  it('trims documents the user may not read and withholds injected content', async () => {
    const { service } = await seeded();
    const outsider = await service.search('phoenix', 'Who handles on-call incidents this week?', {
      top: 5,
      principal: { userId: 'u1' }
    });
    expect(outsider.some((result) => result.id.endsWith('on-call.md'))).toBe(false);

    const approval = await service.search('phoenix', 'Is the mobile release approved?', {
      top: 5,
      principal: { userId: 'u1' }
    });
    expect(approval.some((result) => result.id.endsWith('vendors/notes.md'))).toBe(false);
    expect(await service.search('other-team', 'code freeze', { top: 5, principal: { userId: 'u1' } })).toEqual([]);
  });

  it('skips unchanged documents and removes deleted ones on re-ingestion', async () => {
    const { index, embedder } = await seeded();
    const again = await ingestDocuments(index, embedder, docs, [
      { teamId: 'phoenix', source: 'REPOSITORY', sourceId: 'docs/guidelines/estimation.md' }
    ]);
    expect(again).toMatchObject({ indexed: 0, unchanged: docs.length, removed: 1 });
    expect(await index.documentHash('phoenix', 'REPOSITORY', 'docs/guidelines/estimation.md')).toBeUndefined();
  });
});

describe('knowledge sources', () => {
  it('pages through Confluence v2 spaces in storage format', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          results: [
            {
              id: '11',
              title: 'Runbook',
              body: { storage: { value: '<h1>Deploy</h1><p>Steps</p>' } },
              _links: { webui: '/spaces/ENG/pages/11' }
            }
          ],
          _links: { next: '/wiki/api/v2/spaces/7/pages?cursor=abc' }
        })
      )
      .mockResolvedValueOnce(Response.json({ results: [], _links: {} }));
    const source = new ConfluenceSource({
      baseUrl: 'https://x.atlassian.net',
      email: 'a@x.com',
      token: 't',
      spaceIds: ['7'],
      teamId: 'phoenix',
      http: http(fetchImpl)
    });

    const { documents } = await source.pull();
    expect(documents).toEqual([
      expect.objectContaining({
        sourceId: '11',
        title: 'Runbook',
        url: 'https://x.atlassian.net/wiki/spaces/ENG/pages/11'
      })
    ]);
    expect(documents[0]?.text).toContain('# Deploy');
    expect(String(fetchImpl.mock.calls[1]?.[0])).toContain('cursor=abc');
  });

  it('reads SharePoint changes through Graph delta with permissions as ACL entries', async () => {
    const credential: TokenCredential = {
      getToken: async () => ({ token: 'g', expiresOnTimestamp: Date.now() + 60_000 }) as AccessToken
    };
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/root/delta')) {
        return Response.json({
          value: [
            { id: 'i1', name: 'Policy.md', webUrl: 'https://sp/Policy.md', file: {} },
            { id: 'i2', deleted: {} },
            { id: 'i3', name: 'Deck.pptx', file: {} }
          ],
          '@odata.deltaLink': 'https://graph/delta?token=next'
        });
      }
      if (url.endsWith('/content')) return new Response('# Policy\nText');
      return Response.json({ value: [{ grantedToV2: { group: { id: 'group-eng' } } }] });
    });
    const source = new SharePointSource({ driveId: 'd1', teamId: 'phoenix', credential, http: http(fetchImpl) });

    const result = await source.pull();
    expect(result.documents).toEqual([
      expect.objectContaining({ sourceId: 'i1', title: 'Policy', acl: ['group-eng'] })
    ]);
    expect(result.removedSourceIds).toEqual(['i2']);
    expect(source.deltaLink).toBe('https://graph/delta?token=next');
  });

  it('builds Azure AI Search hybrid queries with security-trimming filters', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ value: [] }));
    const index = new AzureAISearchIndex({
      endpoint: 'https://s.search.windows.net',
      indexName: 'k',
      apiKey: 'key',
      dimensions: 4,
      fetchImpl
    });

    await index.hybridSearch({
      teamId: "o'brien",
      query: 'freeze',
      embedding: [0, 1, 0, 0],
      principalIds: ['u1', 'g1'],
      top: 3
    });
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as { filter: string; vectorQueries: unknown[] };
    expect(body.filter).toBe(
      "teamId eq 'o''brien' and (isPublic eq true or acl/any(entry: search.in(entry, 'u1,g1', ',')))"
    );
    expect(body.vectorQueries).toHaveLength(1);
  });
});
