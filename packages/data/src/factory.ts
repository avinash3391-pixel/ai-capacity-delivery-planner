import pg from 'pg';
import type { AppConfig } from '@planner/platform';
import { AzureBlobStore, ServiceBusMessageBus } from './azure.js';
import { createMemoryDataPlatform } from './memory.js';
import type { DataPlatform } from './ports.js';
import { PostgresAuditLog, PostgresDatasetStore, PostgresOutbox } from './postgres.js';
import { connectRedis, RedisCache, RedisIdempotencyStore, RedisRateLimiter } from './redis.js';

/** Memory adapters unless the store is configured; each Azure adapter replaces its in-memory port. */
export async function createDataPlatform(config: AppConfig): Promise<DataPlatform> {
  const store = config.store;
  const platform = createMemoryDataPlatform();
  if (store.kind === 'memory') return platform;

  const pool = new pg.Pool({ connectionString: store.databaseUrl, max: 10 });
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
    audit: new PostgresAuditLog(pool),
    outbox: new PostgresOutbox(pool),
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
