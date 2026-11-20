import type { z } from 'zod';
import { scrubUrl, traced } from '@planner/platform';

export class HttpError extends Error {
  constructor(
    readonly service: string,
    readonly status: number,
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export class CircuitOpenError extends Error {
  constructor(readonly service: string) {
    super(`${service} is temporarily unavailable (circuit open after repeated failures).`);
    this.name = 'CircuitOpenError';
  }
}

export interface HttpClientOptions {
  service: string;
  userAgent?: string;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export interface RequestOptions extends Omit<RequestInit, 'headers' | 'signal'> {
  headers?: Record<string, string>;
  /** Allows retrying a POST that does not change state, such as a search query. */
  idempotent?: boolean;
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const SECRET_PATTERNS: [RegExp, string][] = [
  [/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]'],
  [
    /("?(?:access_token|refresh_token|client_secret|password|api[_-]?key|token)"?\s*[:=]\s*"?)[^",&\s]+/gi,
    '$1[redacted]'
  ]
];

export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}

/** Milliseconds to wait from Retry-After (seconds or HTTP date) or X-Ratelimit-Reset (Unix seconds). */
export function retryDelayFromHeaders(headers: Headers, now: number): number | undefined {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - now);
  return undefined;
}

/** Fetch wrapper with timeouts, bounded retries with full-jitter backoff, server rate-limit hints and a circuit breaker. */
export class ResilientHttpClient {
  private failures = 0;
  private openedAt?: number;
  private readonly options: Required<Omit<HttpClientOptions, 'userAgent'>> & { userAgent?: string };

  constructor(options: HttpClientOptions) {
    this.options = {
      timeoutMs: 15_000,
      maxRetries: 3,
      baseDelayMs: 500,
      maxDelayMs: 30_000,
      breakerThreshold: 5,
      breakerCooldownMs: 60_000,
      fetchImpl: (input, init) => globalThis.fetch(input, init),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
      random: Math.random,
      ...(Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as HttpClientOptions)
    };
  }

  get circuitState(): 'CLOSED' | 'OPEN' | 'HALF_OPEN' {
    if (this.openedAt === undefined) return 'CLOSED';
    return this.options.now() - this.openedAt >= this.options.breakerCooldownMs ? 'HALF_OPEN' : 'OPEN';
  }

  async request(url: string | URL, init: RequestOptions = {}): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase();
    return traced(
      `${this.options.service} ${method}`,
      { 'peer.service': this.options.service, 'http.request.method': method, 'url.full': scrubUrl(String(url)) },
      async (span) => {
        const response = await this.send(url, method, init);
        span.setAttribute('http.response.status_code', response.status);
        return response;
      }
    );
  }

  private async send(url: string | URL, method: string, init: RequestOptions): Promise<Response> {
    if (this.circuitState === 'OPEN') throw new CircuitOpenError(this.options.service);
    const retryable = init.idempotent ?? (method === 'GET' || method === 'HEAD');
    const { idempotent: _idempotent, ...requestInit } = init;
    const headers = {
      Accept: 'application/json',
      ...(this.options.userAgent ? { 'User-Agent': this.options.userAgent } : {}),
      ...init.headers
    };

    for (let attempt = 0; ; attempt++) {
      let delay: number | undefined;
      try {
        const response = await this.options.fetchImpl(url, {
          ...requestInit,
          headers,
          signal: AbortSignal.timeout(this.options.timeoutMs)
        });
        if (response.ok) {
          this.recordSuccess();
          return response;
        }
        const isRetryable = RETRYABLE_STATUS.has(response.status);
        if (!isRetryable || !retryable || attempt >= this.options.maxRetries) {
          if (isRetryable) this.recordFailure();
          const details = redact((await response.text()).slice(0, 300));
          throw new HttpError(
            this.options.service,
            response.status,
            `${this.options.service} request failed (${response.status} ${response.statusText})${details ? `: ${details}` : ''}`,
            isRetryable
          );
        }
        delay = retryDelayFromHeaders(response.headers, this.options.now());
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (!retryable || attempt >= this.options.maxRetries) {
          this.recordFailure();
          const reason = error instanceof Error ? error.message : String(error);
          throw new HttpError(
            this.options.service,
            0,
            `${this.options.service} request failed: ${redact(reason)}`,
            true
          );
        }
      }
      const backoff =
        this.options.random() * Math.min(this.options.maxDelayMs, this.options.baseDelayMs * 2 ** attempt);
      await this.options.sleep(Math.min(this.options.maxDelayMs, delay ?? backoff));
    }
  }

  async json<T>(url: string | URL, init: RequestOptions = {}, schema?: z.ZodType<T>): Promise<T> {
    const response = await this.request(url, init);
    const payload: unknown = await response.json();
    if (!schema) return payload as T;
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new HttpError(
        this.options.service,
        response.status,
        `${this.options.service} returned an unexpected payload: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
        false
      );
    }
    return parsed.data;
  }

  private recordSuccess(): void {
    this.failures = 0;
    this.openedAt = undefined;
  }

  private recordFailure(): void {
    this.failures++;
    if (this.circuitState === 'HALF_OPEN' || this.failures >= this.options.breakerThreshold) {
      this.openedAt = this.options.now();
    }
  }
}
