import { DefaultAzureCredential, getBearerTokenProvider } from '@azure/identity';
import { AzureOpenAI, OpenAI } from 'openai';
import type { LlmConfig } from '@planner/platform';

export interface Embedder {
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

export function cosine(left: number[], right: number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index++) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Offline embedder (signed feature hashing of words and bigrams); deterministic, for tests and air-gapped demos. */
export class HashingEmbedder implements Embedder {
  constructor(readonly dimensions = 1536) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const vector = new Array<number>(this.dimensions).fill(0);
      const tokens = tokenize(text);
      const features = [...tokens, ...tokens.slice(1).map((token, index) => `${tokens[index]}_${token}`)];
      for (const feature of features) {
        const hash = fnv1a(feature);
        vector[hash % this.dimensions] += hash & 1 ? 1 : -1;
      }
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
      return vector.map((value) => value / norm);
    });
  }
}

/** Azure AI Foundry / OpenAI embeddings (for example text-embedding-3-large reduced to 1536 dimensions). */
export class OpenAIEmbedder implements Embedder {
  private readonly client: OpenAI;

  constructor(
    private readonly config: Pick<
      LlmConfig,
      'provider' | 'endpoint' | 'apiKey' | 'apiVersion' | 'embeddingModel' | 'embeddingDimensions'
    >
  ) {
    this.client =
      config.provider === 'azure-foundry'
        ? new AzureOpenAI({
            endpoint: config.endpoint,
            apiVersion: config.apiVersion,
            ...(config.apiKey
              ? { apiKey: config.apiKey }
              : {
                  azureADTokenProvider: getBearerTokenProvider(
                    new DefaultAzureCredential(),
                    'https://cognitiveservices.azure.com/.default'
                  )
                })
          })
        : new OpenAI({
            apiKey: config.apiKey ?? 'not-needed',
            ...(config.endpoint ? { baseURL: config.endpoint } : {})
          });
  }

  get dimensions() {
    return this.config.embeddingDimensions;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let index = 0; index < texts.length; index += 64) {
      const response = await this.client.embeddings.create({
        model: this.config.embeddingModel,
        input: texts.slice(index, index + 64).map((text) => text.slice(0, 24_000)),
        dimensions: this.config.embeddingDimensions
      });
      vectors.push(...response.data.sort((a, b) => a.index - b.index).map((entry) => entry.embedding));
    }
    return vectors;
  }
}
