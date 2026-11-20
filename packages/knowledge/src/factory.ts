import { existsSync } from 'node:fs';
import { DefaultAzureCredential, ClientSecretCredential } from '@azure/identity';
import pg from 'pg';
import type { PlanningDatasetProvider } from '@planner/connectors';
import type { AppConfig } from '@planner/platform';
import { cosine, HashingEmbedder, OpenAIEmbedder, type Embedder } from './embeddings.js';
import {
  AzureAISearchIndex,
  MemoryKnowledgeIndex,
  PostgresKnowledgeIndex,
  type KnowledgeIndex
} from './index-store.js';
import { ingestDocuments, ingestSources, type IngestionStats } from './ingestion.js';
import { KnowledgeService, type InjectionScreen, type KnowledgePrincipal, type KnowledgeResult } from './service.js';
import {
  ConfluenceSource,
  JiraTextSource,
  MarkdownRepositorySource,
  SharePointSource,
  type KnowledgeSource,
  type SourceDocument
} from './sources.js';

export interface KnowledgeRuntime {
  search(
    teamId: string,
    query: string,
    options: { top: number; principal: KnowledgePrincipal }
  ): Promise<KnowledgeResult[]>;
  ingest(): Promise<Record<string, IngestionStats>>;
  similarity(query: string, documents: { id: string; text: string }[]): Promise<Map<string, number>>;
}

export interface KnowledgeRuntimeOptions {
  datasets: PlanningDatasetProvider;
  teamId: string;
  screen?: InjectionScreen;
  /** Documents indexed on first use when no external source is configured (demo corpus). */
  seedDocuments?: SourceDocument[];
}

function createIndex(config: AppConfig): KnowledgeIndex {
  const { knowledge } = config;
  if (knowledge.index === 'azure-search' && knowledge.azureSearch) {
    const { endpoint, key, indexName } = knowledge.azureSearch;
    const credential = new DefaultAzureCredential();
    return new AzureAISearchIndex({
      endpoint,
      indexName,
      apiKey: key,
      getToken: key ? undefined : async () => (await credential.getToken('https://search.azure.com/.default')).token,
      dimensions: config.llm?.embeddingDimensions ?? 1536
    });
  }
  if (knowledge.index === 'postgres' && config.store.kind === 'postgres') {
    return new PostgresKnowledgeIndex(new pg.Pool({ connectionString: config.store.databaseUrl, max: 5 }));
  }
  return new MemoryKnowledgeIndex();
}

function createEmbedder(config: AppConfig): Embedder {
  return config.llm ? new OpenAIEmbedder(config.llm) : new HashingEmbedder(1536);
}

function createSources(config: AppConfig, options: KnowledgeRuntimeOptions): KnowledgeSource[] {
  const { knowledge } = config;
  const sources: KnowledgeSource[] = [new JiraTextSource(() => options.datasets.getDataset())];
  if (knowledge.docsDir && existsSync(knowledge.docsDir))
    sources.push(new MarkdownRepositorySource(knowledge.docsDir, options.teamId));
  if (knowledge.confluence) sources.push(new ConfluenceSource({ ...knowledge.confluence, teamId: options.teamId }));
  if (knowledge.sharePointDriveId && config.graph) {
    const { tenantId, clientId, clientSecret } = config.graph;
    sources.push(
      new SharePointSource({
        driveId: knowledge.sharePointDriveId,
        teamId: options.teamId,
        credential: clientSecret
          ? new ClientSecretCredential(tenantId, clientId, clientSecret)
          : new DefaultAzureCredential()
      })
    );
  }
  return sources;
}

/** Search waits for the first ingestion, so a fresh process answers from indexed content. */
export function createKnowledgeRuntime(config: AppConfig, options: KnowledgeRuntimeOptions): KnowledgeRuntime {
  const index = createIndex(config);
  const embedder = createEmbedder(config);
  const service = new KnowledgeService(index, embedder, options.screen);
  const sources = createSources(config, options);
  const ingest = async () => {
    const results = await ingestSources(index, embedder, sources);
    if (options.seedDocuments?.length) results.SEED = await ingestDocuments(index, embedder, options.seedDocuments);
    return results;
  };
  let ready: Promise<unknown> | undefined;
  return {
    ingest,
    async similarity(query, documents) {
      if (!documents.length) return new Map();
      const [queryVector, ...vectors] = await embedder.embed([query, ...documents.map((document) => document.text)]);
      return new Map(
        documents.map((document, index) => [document.id, Math.max(0, cosine(queryVector, vectors[index]))])
      );
    },
    async search(teamId, query, searchOptions) {
      ready ??= ingest().catch(() => undefined);
      await ready;
      return service.search(teamId, query, searchOptions);
    }
  };
}
