import '@planner/platform/load-env';
import { createPlanningDatasetProvider, defaultEpicId } from '@planner/connectors';
import {
  createDataPlatform,
  dispatchOutbox,
  exportAuditDay,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider,
  workerSubscriptions
} from '@planner/data';
import { createKnowledgeRuntime } from '@planner/knowledge';
import { loadConfig, log } from '@planner/platform';
import { createWebhookServer } from './webhooks.js';
import { createSyncWorker } from './worker.js';

const config = loadConfig();
const platform = await createDataPlatform(config);
const teamId = config.planning.teamId ?? 'phoenix';
const live = new ManagerPlanningDatasetProvider(
  new ManagerLeaveDatasetProvider(
    new ManagerRosterDatasetProvider(createPlanningDatasetProvider(), platform.managerMembership),
    platform.managerLeaves
  ),
  platform.managerPlanning
);
const knowledge = config.flags.knowledge ? createKnowledgeRuntime(config, { datasets: live, teamId }) : undefined;
const worker = createSyncWorker({
  platform,
  live,
  teamId,
  epicId: defaultEpicId(config),
  source:
    config.data.source === 'real'
      ? 'JIRA+WORKDAY'
      : config.data.source === 'hybrid'
        ? 'JIRA+MOCK-CAPACITY'
        : 'MOCK',
  proactive: config.flags.proactiveAlerts,
  ingestKnowledge: knowledge ? () => knowledge.ingest() : undefined
});

const safely = (name: string, task: () => Promise<unknown>) => () => {
  task().catch((error: unknown) => log('error', `${name} failed`, { error }));
};
const exportYesterdaysAudit = async () => {
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const result = await exportAuditDay(platform.audit, platform.blobs, teamId, day);
  if (result.written) log('info', 'audit exported', { blob: result.name, events: result.events });
};

const unsubscribes = await Promise.all(
  workerSubscriptions.map((subscription) => platform.bus.subscribe(subscription, worker.handle))
);
const timers = [
  setInterval(safely('reconcile', worker.reconcile), config.sync.intervalSeconds * 1000),
  setInterval(
    safely('outbox', () => dispatchOutbox(platform.outbox, platform.bus)),
    5000
  ),
  // Hourly check; each day file is written once.
  setInterval(safely('audit export', exportYesterdaysAudit), 60 * 60 * 1000),
  // Hourly check; the digest goes out once per ISO week from Monday 08:00 UTC.
  setInterval(
    safely('weekly digest', () => worker.weeklyDigest()),
    60 * 60 * 1000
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
safely('audit export', exportYesterdaysAudit)();
if (knowledge) safely('initial knowledge ingest', () => knowledge.ingest())();

const server = createWebhookServer({ outbox: platform.outbox, teamId, jiraSecret: config.jira?.webhookSecret });
server.listen(config.sync.port, () => log('info', `sync-worker listening on ${config.sync.port}`));

const shutdown = async () => {
  timers.forEach(clearInterval);
  server.close();
  await Promise.all(unsubscribes.map((unsubscribe) => unsubscribe()));
  await platform.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
