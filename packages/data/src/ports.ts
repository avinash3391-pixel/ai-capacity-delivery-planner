import type { PlanningDataset } from '@planner/domain';

export const plannerTopics = ['source.changed', 'snapshot.recompute', 'alerts.evaluate', 'knowledge.ingest'] as const;
export type PlannerTopic = (typeof plannerTopics)[number];

/** Topics each worker subscription handles (one topic per message subject on the planner-events topic). */
export const plannerSubscriptions = {
  'snapshot-recompute': ['source.changed', 'snapshot.recompute'],
  'alerts-evaluate': ['alerts.evaluate'],
  'knowledge-ingest': ['knowledge.ingest']
} as const satisfies Record<string, readonly PlannerTopic[]>;
export type PlannerSubscription = keyof typeof plannerSubscriptions;

/** Whether a subscription receives a topic; unknown subscription names receive every topic. */
export function subscriptionAccepts(subscription: string, topic: string): boolean {
  const topics = (plannerSubscriptions as Record<string, readonly string[]>)[subscription];
  return !topics || topics.includes(topic);
}

export interface BusMessage {
  id: string;
  topic: PlannerTopic;
  teamId: string;
  payload: Record<string, unknown>;
}

export interface StoredDataset {
  id: string;
  teamId: string;
  inputHash: string;
  source: string;
  dataset: PlanningDataset;
  createdAt: string;
}

export interface DatasetStore {
  /** Idempotent: an identical dataset (same hash) is stored once. */
  saveDataset(
    teamId: string,
    dataset: PlanningDataset,
    source: string
  ): Promise<{ snapshot: StoredDataset; created: boolean }>;
  latestDataset(teamId: string): Promise<StoredDataset | undefined>;
}

export interface AuditEventInput {
  teamId: string;
  actor: string;
  action: string;
  subject?: string;
  details?: Record<string, unknown>;
}

export interface AuditLog {
  append(event: AuditEventInput): Promise<void>;
  recent(teamId: string, limit: number): Promise<(AuditEventInput & { occurredAt: string })[]>;
  /** Events with fromIso <= occurredAt < toIso, oldest first. */
  between(teamId: string, fromIso: string, toIso: string): Promise<(AuditEventInput & { occurredAt: string })[]>;
}

export interface OutboxEntry {
  id: string;
  teamId: string;
  topic: PlannerTopic;
  payload: Record<string, unknown>;
  attempts: number;
}

export interface Outbox {
  enqueue(teamId: string, topic: PlannerTopic, payload: Record<string, unknown>): Promise<void>;
  claimPending(limit: number): Promise<OutboxEntry[]>;
  markDispatched(id: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
}

export interface MessageBus {
  publish(message: BusMessage): Promise<void>;
  subscribe(subscription: string, handler: (message: BusMessage) => Promise<void>): Promise<() => Promise<void>>;
}

export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

export interface IdempotencyStore {
  /** True the first time a key is seen within the TTL. */
  claim(key: string, ttlSeconds: number): Promise<boolean>;
  /** Frees a claim whose work failed, so a redelivery is processed. */
  release(key: string): Promise<void>;
}

export interface RateLimiter {
  hit(key: string, limit: number, windowSeconds: number): Promise<{ allowed: boolean; remaining: number }>;
}

export interface BlobStore {
  put(container: string, name: string, body: string | Buffer, contentType?: string): Promise<void>;
  get(container: string, name: string): Promise<Buffer | undefined>;
  exists(container: string, name: string): Promise<boolean>;
}

export interface DataPlatform {
  kind: 'memory' | 'azure';
  datasets: DatasetStore;
  audit: AuditLog;
  outbox: Outbox;
  bus: MessageBus;
  cache: Cache;
  idempotency: IdempotencyStore;
  rateLimiter: RateLimiter;
  blobs: BlobStore;
  close(): Promise<void>;
}
