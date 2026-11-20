import { createClient } from 'redis';
import type { Cache, IdempotencyStore, RateLimiter } from './ports.js';

const createConnection = (url: string) => createClient({ url });
export type RedisConnection = ReturnType<typeof createConnection>;

export async function connectRedis(url: string): Promise<RedisConnection> {
  const client = createConnection(url);
  await client.connect();
  return client;
}

export class RedisCache implements Cache {
  constructor(
    private readonly client: RedisConnection,
    private readonly prefix = 'planner:cache:'
  ) {}

  async get<T>(key: string) {
    const value = await this.client.get(this.prefix + key);
    return typeof value === 'string' ? (JSON.parse(value) as T) : undefined;
  }

  async set(key: string, value: unknown, ttlSeconds: number) {
    await this.client.set(this.prefix + key, JSON.stringify(value), { expiration: { type: 'EX', value: ttlSeconds } });
  }
}

export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(
    private readonly client: RedisConnection,
    private readonly prefix = 'planner:idem:'
  ) {}

  async claim(key: string, ttlSeconds: number) {
    const result = await this.client.set(this.prefix + key, '1', {
      condition: 'NX',
      expiration: { type: 'EX', value: ttlSeconds }
    });
    return result === 'OK';
  }

  async release(key: string) {
    await this.client.del(this.prefix + key);
  }
}

/** Fixed-window limiter; the window starts on the first hit. */
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly client: RedisConnection,
    private readonly prefix = 'planner:rate:'
  ) {}

  async hit(key: string, limit: number, windowSeconds: number) {
    const redisKey = this.prefix + key;
    const count = await this.client.incr(redisKey);
    if (count === 1) await this.client.expire(redisKey, windowSeconds);
    return { allowed: count <= limit, remaining: Math.max(0, limit - count) };
  }
}
