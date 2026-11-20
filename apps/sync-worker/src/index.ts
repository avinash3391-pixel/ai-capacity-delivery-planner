import '@planner/platform/load-env';
import { createPlanningDatasetProvider } from '@planner/connectors';
import { createDataPlatform, dispatchOutbox } from '@planner/data';
import { createKnowledgeRuntime } from '@planner/knowledge';
import { DEFAULT_EPIC_ID } from '@planner/planning';
import { loadConfig } from '@planner/platform';
import { createWebhookServer } from './webhooks.js';
import { createSyncWorker } from './worker.js';

const config = loadConfig();
const platform = await createDataPlatform(config);
const teamId = config.planning.teamId ?? 'phoenix';
const live = createPlanningDatasetProvider();
const knowledge = config.flags.knowledge ? createKnowledgeRuntime(config, { datasets: live, teamId }) : undefined;
const worker = createSyncWorker({
  platform,
  live,
  teamId,
  epicId: config.planning.epicId ?? DEFAULT_EPIC_ID,
  source: config.data.source === 'real' ? 'JIRA+WORKDAY' : 'MOCK',
  ingestKnowledge: knowledge ? () => knowledge.ingest() : undefined
});

const log = (message: string, error?: unknown) =>
  console.log(
    JSON.stringify({
      level: error ? 'error' : 'info',
      message,
      error: error instanceof Error ? error.message : undefined
    })
  );
const safely = (name: string, task: () => Promise<unknown>) => () => {
  task().catch((error: unknown) => log(`${name} failed`, error));
};

const unsubscribes = await Promise.all(
  ['snapshot-recompute', 'alerts-evaluate', 'knowledge-ingest'].map((subscription) =>
    platform.bus.subscribe(subscription, worker.handle)
  )
);
const timers = [
  setInterval(safely('reconcile', worker.reconcile), config.sync.intervalSeconds * 1000),
  setInterval(
    safely('outbox', () => dispatchOutbox(platform.outbox, platform.bus)),
    5000
  ),
  ...(knowledge
    ? [
        setInterval(
          safely('knowledge ingest', () => knowledge.ingest()),
          24 * 60 * 60 * 1000
        )
      ]
    : [])
];
safely('initial reconcile', worker.reconcile)();
if (knowledge) safely('initial knowledge ingest', () => knowledge.ingest())();

const server = createWebhookServer({ outbox: platform.outbox, teamId, jiraSecret: config.jira?.webhookSecret });
server.listen(config.sync.port, () => log(`sync-worker listening on ${config.sync.port}`));

const shutdown = async () => {
  timers.forEach(clearInterval);
  server.close();
  await Promise.all(unsubscribes.map((unsubscribe) => unsubscribe()));
  await platform.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
