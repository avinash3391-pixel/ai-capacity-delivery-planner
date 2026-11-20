import '@planner/platform/load-env';
import { createPlanningDatasetProvider, defaultEpicId } from '@planner/connectors';
import { createDataPlatform } from '@planner/data';
import { CapacityPlannerAgent, createCheckpointer, createPlanningTools } from '@planner/intelligence';
import { loadConfig, log } from '@planner/platform';
import { developmentAuthenticator, entraAuthenticator } from '@planner/intelligence';
import { buildServer } from './server.js';

const config = loadConfig();
const platform = await createDataPlatform(config);
const datasets = createPlanningDatasetProvider();
const epicId = defaultEpicId(config);
const defaultTeamId = config.planning.teamId ?? 'phoenix';
const agent = new CapacityPlannerAgent(datasets, epicId, {
  checkpointer: await createCheckpointer(config),
  audit: platform.audit,
  rateLimiter: platform.rateLimiter
});
const { app } = buildServer({
  datasets,
  registry: createPlanningTools(),
  agent,
  platform,
  epicId,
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
log('info', `planning-api listening on ${config.api.port}`, { auth: config.api.authMode });

const shutdown = async () => {
  await app.close();
  await platform.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
