import '@planner/platform/load-env';
import { createPlanningDatasetProvider, defaultEpicId } from '@planner/connectors';
import {
  createDataPlatform,
  ManagerEditService,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider,
  RelayService
} from '@planner/data';
import { createRelayCalendar, createRelayNetwork } from '@planner/fixtures';
import {
  CapacityPlannerAgent,
  createBreakdownProvider,
  createCheckpointer,
  createPlanningTools,
  createRelayAssistant
} from '@planner/intelligence';
import { loadConfig, log } from '@planner/platform';
import { developmentAuthenticator, entraAuthenticator } from '@planner/intelligence';
import { buildServer } from './server.js';
import { createRelayClock } from './relay-clock.js';

const config = loadConfig();
const platform = await createDataPlatform(config);
const datasets = new ManagerPlanningDatasetProvider(
  new ManagerLeaveDatasetProvider(
    new ManagerRosterDatasetProvider(createPlanningDatasetProvider(), platform.managerMembership),
    platform.managerLeaves
  ),
  platform.managerPlanning
);
const epicId = defaultEpicId(config);
const defaultTeamId = config.planning.teamId ?? 'phoenix';
const managerEdits = new ManagerEditService(datasets, platform);
const agent = new CapacityPlannerAgent(datasets, epicId, {
  checkpointer: await createCheckpointer(config),
  audit: platform.audit,
  rateLimiter: platform.rateLimiter,
  managerEdits
});
const relayClock = createRelayClock(config.demoAsOfDate);
const relayAsOf = relayClock().toISOString().slice(0, 10);
const relayCalendar = createRelayCalendar(relayAsOf);
const relay = new RelayService({
  store: platform.relay,
  calendar: relayCalendar,
  seed: () => createRelayNetwork(relayAsOf),
  audit: platform.audit,
  breakdown: createBreakdownProvider(config),
  allowDemoReset:
    config.data.source === 'mock' && config.api.authMode === 'dev' && config.store.kind === 'memory',
  clock: relayClock
});
const { app } = buildServer({
  datasets,
  registry: createPlanningTools(),
  agent,
  platform,
  epicId,
  managerEdits,
  relay,
  relayAssistant: createRelayAssistant(relay, config),
  jiraBaseUrl: config.jira?.baseUrl,
  writeBackEnabled: config.flags.writeBack,
  requestsPerMinute: config.api.requestsPerMinute,
  allowedOrigins: config.api.allowedOrigins,
  publicUrl: config.api.publicUrl,
  authenticate:
    config.api.authMode === 'entra' && config.api.entra
      ? entraAuthenticator({ ...config.api.entra, defaultTeamId })
      : developmentAuthenticator(defaultTeamId)
});

await app.listen({ port: config.api.port, host: '0.0.0.0' });
log('info', `planning-api listening on ${config.api.port}`, {
  auth: config.api.authMode,
  data: config.data.source,
  relayAsOf,
  relayClock: config.demoAsOfDate ? 'fixed demo' : 'system',
  ai: config.llm ? `${config.llm.provider}:${config.llm.specialistModel}` : 'off (deterministic answers)'
});

const shutdown = async () => {
  await app.close();
  await platform.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
