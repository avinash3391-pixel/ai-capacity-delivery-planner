import { chunkMarkdown, contentHash } from './chunking.js';
import type { Embedder } from './embeddings.js';
import type { KnowledgeIndex } from './index-store.js';
import type { KnowledgeSource, SourceDocument } from './sources.js';

export interface IngestionStats {
  indexed: number;
  unchanged: number;
  removed: number;
  chunks: number;
}

/** Delta-aware ingestion: unchanged content (same hash) is skipped, removed items are deleted. */
export async function ingestDocuments(
  index: KnowledgeIndex,
  embedder: Embedder,
  documents: SourceDocument[],
  removed: { teamId: string; source: string; sourceId: string }[] = []
): Promise<IngestionStats> {
  const stats: IngestionStats = { indexed: 0, unchanged: 0, removed: 0, chunks: 0 };
  const seen = new Set<string>();
  for (const document of documents) {
    const key = `${document.teamId}|${document.source}|${document.sourceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hash = contentHash(`${document.title}\n${document.acl.join(',')}\n${document.text}`);
    if ((await index.documentHash(document.teamId, document.source, document.sourceId)) === hash) {
      stats.unchanged++;
      continue;
    }
    const chunks = chunkMarkdown(document.text, document.title);
    const embeddings = await embedder.embed(chunks.map((chunk) => `${chunk.heading}\n${chunk.content}`));
    const { text: _text, ...metadata } = document;
    await index.upsert(
      { ...metadata, contentHash: hash },
      chunks.map((chunk, position) => ({ ...chunk, embedding: embeddings[position] }))
    );
    stats.indexed++;
    stats.chunks += chunks.length;
  }
  for (const entry of removed) {
    await index.remove(entry.teamId, entry.source, entry.sourceId);
    stats.removed++;
  }
  return stats;
}

export async function ingestSources(
  index: KnowledgeIndex,
  embedder: Embedder,
  sources: KnowledgeSource[]
): Promise<Record<string, IngestionStats>> {
  const results: Record<string, IngestionStats> = {};
  for (const source of sources) {
    const { documents, removedSourceIds } = await source.pull();
    const teamId = documents[0]?.teamId;
    results[source.name] = await ingestDocuments(
      index,
      embedder,
      documents,
      teamId ? removedSourceIds.map((sourceId) => ({ teamId, source: source.name, sourceId })) : []
    );
  }
  return results;
}
