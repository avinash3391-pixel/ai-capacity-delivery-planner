import { DefaultAzureCredential } from '@azure/identity';
import pg from 'pg';
import type { AppConfig, StoreConfig } from '@planner/platform';
import { AzureBlobStore, ServiceBusMessageBus } from './azure.js';
import { createMemoryDataPlatform } from './memory.js';
import type { DataPlatform } from './ports.js';
import {
  PostgresAuditLog,
  PostgresDatasetStore,
  PostgresLearningStore,
  PostgresManagerLeaveStore,
  PostgresManagerMembershipStore,
  PostgresManagerPlanningSettingsStore,
  PostgresOutbox
} from './postgres.js';
import { connectRedis, RedisCache, RedisIdempotencyStore, RedisRateLimiter } from './redis.js';
import { PostgresRelayStore } from './relay-store.js';

const POSTGRES_ENTRA_SCOPE = 'https://ossrdbms-aad.database.windows.net/.default';

/** Password from the URL, or a managed-identity access token fetched for each new connection. */
export function createPostgresPool(store: Extract<StoreConfig, { kind: 'postgres' }>, max = 10): pg.Pool {
  if (store.databaseAuth !== 'entra') return new pg.Pool({ connectionString: store.databaseUrl, max });
  const credential = new DefaultAzureCredential();
  return new pg.Pool({
    connectionString: store.databaseUrl,
    max,
    password: async () => (await credential.getToken(POSTGRES_ENTRA_SCOPE)).token
  });
}

/** Memory adapters unless the store is configured; each Azure adapter replaces its in-memory port. */
export async function createDataPlatform(config: AppConfig): Promise<DataPlatform> {
  const store = config.store;
  const platform = createMemoryDataPlatform();
  if (store.kind === 'memory') return platform;

  const pool = createPostgresPool(store);
  const redis = store.redisUrl ? await connectRedis(store.redisUrl) : undefined;
  const bus =
    store.serviceBusConnectionString || store.serviceBusNamespace
      ? ServiceBusMessageBus.fromConfig({
          connectionString: store.serviceBusConnectionString,
          namespace: store.serviceBusNamespace
        })
      : undefined;
  return {
    kind: 'azure',
    datasets: new PostgresDatasetStore(pool),
    managerLeaves: new PostgresManagerLeaveStore(pool),
    managerMembership: new PostgresManagerMembershipStore(pool),
    managerPlanning: new PostgresManagerPlanningSettingsStore(pool),
    audit: new PostgresAuditLog(pool),
    learning: new PostgresLearningStore(pool),
    outbox: new PostgresOutbox(pool),
    relay: new PostgresRelayStore(pool),
    bus: bus ?? platform.bus,
    cache: redis ? new RedisCache(redis) : platform.cache,
    idempotency: redis ? new RedisIdempotencyStore(redis) : platform.idempotency,
    rateLimiter: redis ? new RedisRateLimiter(redis) : platform.rateLimiter,
    blobs:
      store.blobConnectionString || store.blobAccountUrl
        ? AzureBlobStore.fromConfig({ connectionString: store.blobConnectionString, accountUrl: store.blobAccountUrl })
        : platform.blobs,
    close: async () => {
      await bus?.close();
      await redis?.quit();
      await pool.end();
    }
  };
}
