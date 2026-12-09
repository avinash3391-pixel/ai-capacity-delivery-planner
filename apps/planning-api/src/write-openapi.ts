import { writeFileSync } from 'node:fs';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { createMemoryDataPlatform, RelayService } from '@planner/data';
import { createRelayNetwork, relayCalendar } from '@planner/fixtures';
import { CapacityPlannerAgent, createPlanningTools, developmentAuthenticator } from '@planner/intelligence';
import { buildServer } from './server.js';

/** Microsoft 365 Copilot API plugins expect OpenAPI 3.0.x, so the 3.1 document is down-levelled on request. */
export function toOpenApi30(document: Record<string, unknown>): Record<string, unknown> {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== '$schema')
        .map(([key, entry]) => (key === 'const' ? ['enum', [entry]] : [key, strip(entry)]))
    );
  };
  return { ...(strip(document) as Record<string, unknown>), openapi: '3.0.3' };
}

const datasets = new MockPlanningDatasetProvider();
const platform = createMemoryDataPlatform();
const { openapi } = buildServer({
  datasets,
  registry: createPlanningTools(),
  agent: new CapacityPlannerAgent(datasets, undefined, { models: null }),
  platform,
  epicId: 'PDS-117632',
  authenticate: developmentAuthenticator('phoenix'),
  publicUrl: process.env.API_PUBLIC_URL ?? 'https://planner.example.com',
  relay: new RelayService({
    store: platform.relay,
    calendar: relayCalendar,
    seed: createRelayNetwork
  })
});
const target = process.argv[2] ?? 'openapi.json';
writeFileSync(
  target,
  `${JSON.stringify(process.argv.includes('--openapi-3.0') ? toOpenApi30(openapi) : openapi, null, 2)}\n`
);
console.log(`Wrote ${target}`);
