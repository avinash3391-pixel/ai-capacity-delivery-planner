import { DefaultAzureCredential, getBearerTokenProvider } from '@azure/identity';
import { AzureOpenAI, OpenAI } from 'openai';
import { recordModelTokens, traced, type LlmConfig } from '@planner/platform';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
}

export interface ChatResult {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ChatModel {
  readonly name: string;
  complete(request: ChatRequest): Promise<ChatResult>;
}

/** Router: fast intent/parameter extraction. Specialist: composition. Reasoning: optional hard trade-offs. */
export interface ModelSet {
  router: ChatModel;
  specialist: ChatModel;
  reasoning?: ChatModel;
}

export class OpenAIChatModel implements ChatModel {
  constructor(
    private readonly client: OpenAI,
    readonly name: string,
    private readonly timeoutMs = 20_000
  ) {}

  async complete(request: ChatRequest): Promise<ChatResult> {
    // Prompts and completions are never recorded; only model, sizes and token usage.
    return traced(
      `chat ${this.name}`,
      { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': this.name },
      async (span) => {
        const response = await this.client.chat.completions.create(
          {
            model: this.name,
            messages: request.messages,
            ...(request.maxTokens ? { max_completion_tokens: request.maxTokens } : {}),
            ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
            ...(request.json ? { response_format: { type: 'json_object' as const } } : {})
          },
          { timeout: this.timeoutMs, maxRetries: 1 }
        );
        const result = {
          content: response.choices[0]?.message?.content ?? '',
          model: response.model,
          inputTokens: response.usage?.prompt_tokens ?? 0,
          outputTokens: response.usage?.completion_tokens ?? 0
        };
        span.setAttributes({
          'gen_ai.response.model': result.model,
          'gen_ai.usage.input_tokens': result.inputTokens,
          'gen_ai.usage.output_tokens': result.outputTokens
        });
        recordModelTokens(this.name, result.inputTokens, result.outputTokens);
        return result;
      }
    );
  }
}

export class FallbackChatModel implements ChatModel {
  readonly name: string;

  constructor(private readonly models: ChatModel[]) {
    if (!models.length) throw new Error('FallbackChatModel needs at least one model.');
    this.name = models.map((model) => model.name).join(' -> ');
  }

  async complete(request: ChatRequest): Promise<ChatResult> {
    let lastError: unknown;
    for (const model of this.models) {
      try {
        return await model.complete(request);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('All models failed.');
  }
}

export class BudgetExceededError extends Error {
  constructor() {
    super('The daily model token budget is exhausted; answering deterministically.');
    this.name = 'BudgetExceededError';
  }
}

/** Caps output tokens per request and total tokens per UTC day. */
export class BudgetedChatModel implements ChatModel {
  private day = '';
  private used = 0;

  constructor(
    private readonly inner: ChatModel,
    private readonly dailyTokens: number,
    private readonly maxTokensPerRequest = 1200,
    private readonly now: () => Date = () => new Date()
  ) {}

  get name() {
    return this.inner.name;
  }

  get tokensUsedToday() {
    return this.used;
  }

  async complete(request: ChatRequest): Promise<ChatResult> {
    const today = this.now().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.used = 0;
    }
    if (this.used >= this.dailyTokens) throw new BudgetExceededError();
    const result = await this.inner.complete({
      ...request,
      maxTokens: Math.min(request.maxTokens ?? this.maxTokensPerRequest, this.maxTokensPerRequest)
    });
    this.used += result.inputTokens + result.outputTokens;
    return result;
  }
}

/** Deterministic stand-in for tests and evals: replies come from a script or a function. */
export class FakeChatModel implements ChatModel {
  readonly calls: ChatRequest[] = [];

  constructor(
    private readonly reply: string[] | ((request: ChatRequest) => string),
    readonly name = 'fake-model'
  ) {}

  async complete(request: ChatRequest): Promise<ChatResult> {
    this.calls.push(request);
    const content = typeof this.reply === 'function' ? this.reply(request) : (this.reply.shift() ?? '');
    return { content, model: this.name, inputTokens: 10, outputTokens: 10 };
  }
}

function clientFor(config: LlmConfig): OpenAI {
  if (config.provider === 'azure-foundry') {
    return new AzureOpenAI({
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
    });
  }
  return new OpenAI({
    apiKey: config.apiKey ?? 'not-needed',
    ...(config.endpoint ? { baseURL: config.endpoint } : {})
  });
}

export function createModelSet(config: LlmConfig | undefined): ModelSet | undefined {
  if (!config) return undefined;
  const client = clientFor(config);
  const model = (name: string) => {
    const primary = new OpenAIChatModel(client, name, config.timeoutMs);
    const withFallback = config.fallbackModel
      ? new FallbackChatModel([primary, new OpenAIChatModel(client, config.fallbackModel, config.timeoutMs)])
      : primary;
    return new BudgetedChatModel(withFallback, config.dailyTokenBudget);
  };
  return {
    router: model(config.routerModel ?? config.specialistModel),
    specialist: model(config.specialistModel),
    ...(config.reasoningModel ? { reasoning: model(config.reasoningModel) } : {})
  };
}
