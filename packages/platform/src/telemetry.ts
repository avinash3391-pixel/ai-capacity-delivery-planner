import { context, metrics, SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api';

/**
 * Telemetry helpers over the OpenTelemetry API. Without a registered SDK (tests, local runs without
 * APPLICATIONINSIGHTS_CONNECTION_STRING) every call is a cheap no-op.
 */
const tracer = trace.getTracer('capacity-planner');
const meter = metrics.getMeter('capacity-planner');
const durations = meter.createHistogram('planner.operation.duration', {
  unit: 'ms',
  description: 'Duration of planner operations by operation and outcome'
});
const businessEvents = meter.createCounter('planner.events', {
  description: 'Planner business events (assistant turns, tool errors, alerts, approvals)'
});
const modelTokens = meter.createCounter('planner.llm.tokens', { description: 'Model tokens by model and direction' });

const SCRUB_PATTERNS: [RegExp, string][] = [
  [/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  [
    /("?(?:access_token|refresh_token|client_secret|password|api[_-]?key|token|sig|code)"?\s*[:=]\s*"?)[^",&\s]+/gi,
    '$1[redacted]'
  ],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]']
];

/** Removes credentials, tokens and e-mail addresses from text bound for logs or telemetry. */
export function scrub(text: string): string {
  return SCRUB_PATTERNS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}

/** Drops the query string, which can carry search terms or signatures. */
export function scrubUrl(url: string): string {
  const index = url.search(/[?#]/);
  return index === -1 ? url : url.slice(0, index);
}

export function scrubAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => [key, typeof value === 'string' ? scrub(value) : value])
  );
}

/** Runs work inside an active span and records its duration; errors mark the span and are rethrown. */
export async function traced<T>(
  operation: string,
  attributes: Attributes,
  work: (span: Span) => Promise<T> | T
): Promise<T> {
  const started = performance.now();
  return tracer.startActiveSpan(operation, { attributes: scrubAttributes(attributes) }, async (span) => {
    let outcome = 'ok';
    try {
      return await work(span);
    } catch (error) {
      outcome = 'error';
      const message = scrub(error instanceof Error ? error.message : String(error));
      span.recordException({ name: error instanceof Error ? error.name : 'Error', message });
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      throw error;
    } finally {
      durations.record(performance.now() - started, { 'planner.operation': operation, 'planner.outcome': outcome });
      span.end();
    }
  });
}

/** Counts a business event; keep attribute values low-cardinality (no ids, names or free text). */
export function countEvent(name: string, attributes: Record<string, string | number | boolean> = {}): void {
  businessEvents.add(1, { 'planner.event': name, ...attributes });
}

export function recordModelTokens(model: string, inputTokens: number, outputTokens: number): void {
  modelTokens.add(inputTokens, { 'gen_ai.request.model': model, 'gen_ai.token.type': 'input' });
  modelTokens.add(outputTokens, { 'gen_ai.request.model': model, 'gen_ai.token.type': 'output' });
}

type Level = 'debug' | 'info' | 'warn' | 'error';

/** Structured JSON log line with scrubbed fields and trace correlation (Container Apps ships stdout to Log Analytics). */
export function log(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  const spanContext = trace.getSpan(context.active())?.spanContext();
  const safe = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      value instanceof Error ? scrub(value.message) : typeof value === 'string' ? scrub(value) : value
    ])
  );
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message: scrub(message),
    ...safe,
    ...(spanContext ? { traceId: spanContext.traceId, spanId: spanContext.spanId } : {})
  });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}
