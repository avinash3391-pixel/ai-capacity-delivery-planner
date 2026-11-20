import type { Embedder } from './embeddings.js';
import type { KnowledgeIndex, ScoredChunk } from './index-store.js';

export interface KnowledgePrincipal {
  userId: string;
  groups?: string[];
}

export interface KnowledgeResult {
  id: string;
  title: string;
  url?: string;
  snippet: string;
  score: number;
  source: string;
}

/** Screens retrieved text for embedded instructions; returns one flag per document. */
export type InjectionScreen = (documents: string[]) => Promise<boolean[]>;

const SNIPPET_CHARS = 320;

function snippet(chunk: ScoredChunk): string {
  const text = chunk.content.replace(/\s+/g, ' ').trim();
  return text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS).replace(/\s+\S*$/, '')}…` : text;
}

/** Hybrid retrieval with per-user security trimming, injection screening and one citation per document. */
export class KnowledgeService {
  constructor(
    private readonly index: KnowledgeIndex,
    private readonly embedder: Embedder,
    private readonly screen?: InjectionScreen
  ) {}

  async search(
    teamId: string,
    query: string,
    options: { top: number; principal: KnowledgePrincipal }
  ): Promise<KnowledgeResult[]> {
    const [embedding] = await this.embedder.embed([query]);
    const principalIds = [options.principal.userId, ...(options.principal.groups ?? [])];
    const chunks = await this.index.hybridSearch({ teamId, query, embedding, principalIds, top: options.top * 3 });
    const flags = this.screen ? await this.screen(chunks.map((chunk) => chunk.content)) : chunks.map(() => false);
    const byDocument = new Map<string, KnowledgeResult>();
    chunks.forEach((chunk, position) => {
      if (flags[position] || byDocument.has(chunk.documentKey)) return;
      byDocument.set(chunk.documentKey, {
        id: chunk.documentKey,
        title:
          chunk.heading === chunk.title ? chunk.title : `${chunk.title} — ${chunk.heading.split(' > ').at(-1) ?? ''}`,
        url: chunk.url,
        snippet: snippet(chunk),
        score: Math.round(chunk.score * 10_000) / 10_000,
        source: chunk.source
      });
    });
    return [...byDocument.values()].slice(0, options.top);
  }
}

export function recallAtK(results: string[], relevant: string[], k: number): number {
  if (!relevant.length) return 1;
  const top = new Set(results.slice(0, k));
  return relevant.filter((id) => top.has(id)).length / relevant.length;
}
