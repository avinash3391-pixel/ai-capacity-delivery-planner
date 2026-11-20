// Preloaded with `node --import ./dist/instrumentation.js dist/index.js` so hooks exist before app modules load.
import '@azure/monitor-opentelemetry/loader';
import type { IncomingMessage } from 'node:http';
import { DefaultAzureCredential } from '@azure/identity';
import { useAzureMonitor } from '@azure/monitor-opentelemetry';
import { scrub, scrubUrl } from './telemetry.js';

type MonitorOptions = NonNullable<Parameters<typeof useAzureMonitor>[0]>;
type SpanProcessor = NonNullable<MonitorOptions['spanProcessors']>[number];

const URL_ATTRIBUTES = new Set(['url.full', 'http.url', 'http.target', 'url.query']);
const HEALTH_PATHS = new Set(['/healthz', '/v1/health', '/']);

/** Scrubs secrets, e-mail addresses and query strings from every span before export. */
const redactingProcessor: SpanProcessor = {
  onStart: () => undefined,
  onEnd: (span) => {
    // Export is batched and asynchronous, so in-place edits here are what the exporter sends.
    const attributes = span.attributes as Record<string, unknown>;
    for (const [key, value] of Object.entries(attributes)) {
      if (typeof value !== 'string') continue;
      attributes[key] = URL_ATTRIBUTES.has(key) ? scrub(scrubUrl(value)) : scrub(value);
    }
  },
  forceFlush: async () => undefined,
  shutdown: async () => undefined
};

function start(): void {
  const connectionString = process.env.APPLICATIONINSIGHTS_CONNECTION_STRING;
  if (!connectionString) return;
  const ratio = Number(process.env.TELEMETRY_SAMPLING_RATIO ?? '1');
  // Probes would otherwise dominate request telemetry.
  const http = {
    enabled: true,
    ignoreIncomingRequestHook: (request: IncomingMessage) => HEALTH_PATHS.has(scrubUrl(request.url ?? ''))
  };
  useAzureMonitor({
    azureMonitorExporterOptions: {
      connectionString,
      // Entra ID ingestion with the app's managed identity (local auth is disabled on the workspace).
      credential: process.env.AZURE_CLIENT_ID ? new DefaultAzureCredential() : undefined
    },
    samplingRatio: Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : 1,
    enableLiveMetrics: true,
    instrumentationOptions: {
      http,
      azureSdk: { enabled: true },
      postgreSql: { enabled: true },
      redis4: { enabled: true }
    },
    spanProcessors: [redactingProcessor]
  });
}

try {
  start();
} catch (error) {
  // Telemetry must never stop the service.
  console.error(
    JSON.stringify({
      level: 'warn',
      message: 'telemetry disabled',
      error: scrub(error instanceof Error ? error.message : String(error))
    })
  );
}
