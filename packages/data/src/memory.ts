import { randomUUID } from 'node:crypto';
import type { PlanningDataset } from '@planner/domain';
import type {
  AuditEventInput,
  AuditLog,
  BlobStore,
  BusMessage,
  Cache,
  DataPlatform,
  DatasetStore,
  DeliveryOutcome,
  ForecastPrediction,
  IdempotencyStore,
  LearningStore,
  ManagerLeaveInput,
  ManagerLeaveOverride,
  ManagerLeaveStore,
  ManagerMembershipInput,
  ManagerMembershipOverride,
  ManagerMembershipStore,
  ManagerPlanningSettings,
  ManagerPlanningSettingsInput,
  ManagerPlanningSettingsStore,
  MessageBus,
  Outbox,
  OutboxEntry,
  PlannerTopic,
  RateLimiter,
  StoredDataset
} from './ports.js';
import { subscriptionAccepts } from './ports.js';
import { MemoryRelayStore } from './relay-store.js';
import { datasetHash } from './snapshots.js';

type Clock = () => number;

export class MemoryDatasetStore implements DatasetStore {
  private readonly rows: StoredDataset[] = [];

  async saveDataset(teamId: string, dataset: PlanningDataset, source: string) {
    const inputHash = datasetHash(dataset);
    const existing = this.rows.find((row) => row.teamId === teamId && row.inputHash === inputHash);
    if (existing) return { snapshot: structuredClone(existing), created: false };
    const snapshot: StoredDataset = {
      id: String(this.rows.length + 1),
      teamId,
      inputHash,
      source,
      dataset: structuredClone(dataset),
      createdAt: new Date().toISOString()
    };
    this.rows.push(snapshot);
    return { snapshot: structuredClone(snapshot), created: true };
  }

  async latestDataset(teamId: string) {
    const latest = this.rows.filter((row) => row.teamId === teamId).at(-1);
    return latest ? structuredClone(latest) : undefined;
  }
}

export class MemoryManagerLeaveStore implements ManagerLeaveStore {
  readonly rows: ManagerLeaveOverride[] = [];

  async list(teamId: string, employeeId?: string) {
    return structuredClone(
      this.rows
        .filter((row) => row.teamId === teamId && row.active && (!employeeId || row.employeeId === employeeId))
        .sort((left, right) => left.startDate.localeCompare(right.startDate) || left.id.localeCompare(right.id))
    );
  }

  async save(teamId: string, actor: string, input: ManagerLeaveInput) {
    const existing = input.id
      ? this.rows.find((row) => row.teamId === teamId && row.id === input.id)
      : undefined;
    if (input.id && !existing) throw new Error(`Unknown manager leave ${input.id}.`);
    const now = new Date().toISOString();
    const row: ManagerLeaveOverride = {
      ...input,
      id: existing?.id ?? input.id ?? randomUUID(),
      teamId,
      actor,
      revision: (existing?.revision ?? 0) + 1,
      active: true,
      reconciled: false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    if (existing) this.rows.splice(this.rows.indexOf(existing), 1, row);
    else this.rows.push(row);
    return structuredClone(row);
  }

  async revoke(teamId: string, id: string, actor: string) {
    return this.transition(teamId, id, actor, { active: false, reconciled: false });
  }

  async reconcile(teamId: string, id: string, actor: string) {
    return this.transition(teamId, id, actor, { reconciled: true });
  }

  private transition(
    teamId: string,
    id: string,
    actor: string,
    values: Partial<Pick<ManagerLeaveOverride, 'active' | 'reconciled'>>
  ) {
    const existing = this.rows.find((row) => row.teamId === teamId && row.id === id);
    if (!existing) return undefined;
    const row: ManagerLeaveOverride = {
      ...existing,
      ...values,
      actor,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString()
    };
    this.rows.splice(this.rows.indexOf(existing), 1, row);
    return structuredClone(row);
  }
}

export class MemoryManagerMembershipStore implements ManagerMembershipStore {
  readonly rows: ManagerMembershipOverride[] = [];

  async list(teamId: string, employeeId?: string) {
    return structuredClone(
      this.rows.filter(
        (row) => row.teamId === teamId && row.active && (!employeeId || row.employeeId === employeeId)
      )
    );
  }

  async save(teamId: string, actor: string, input: ManagerMembershipInput) {
    const existing = input.id
      ? this.rows.find((row) => row.teamId === teamId && row.id === input.id)
      : this.rows.find((row) => row.teamId === teamId && row.employeeId === input.employeeId && row.active);
    if (input.id && !existing) throw new Error(`Unknown membership override ${input.id}.`);
    const now = new Date().toISOString();
    const row: ManagerMembershipOverride = {
      ...input,
      id: existing?.id ?? input.id ?? randomUUID(),
      teamId,
      actor,
      revision: (existing?.revision ?? 0) + 1,
      active: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    if (existing) this.rows.splice(this.rows.indexOf(existing), 1, row);
    else this.rows.push(row);
    return structuredClone(row);
  }

  async revoke(teamId: string, id: string, actor: string) {
    const existing = this.rows.find((row) => row.teamId === teamId && row.id === id);
    if (!existing) return undefined;
    const row: ManagerMembershipOverride = {
      ...existing,
      actor,
      revision: existing.revision + 1,
      active: false,
      updatedAt: new Date().toISOString()
    };
    this.rows.splice(this.rows.indexOf(existing), 1, row);
    return structuredClone(row);
  }
}

export class MemoryManagerPlanningSettingsStore implements ManagerPlanningSettingsStore {
  private readonly rows = new Map<string, ManagerPlanningSettings>();

  async get(teamId: string) {
    const row = this.rows.get(teamId);
    return row?.active ? structuredClone(row) : undefined;
  }

  async save(teamId: string, actor: string, input: ManagerPlanningSettingsInput) {
    const existing = this.rows.get(teamId);
    const supplied = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    return this.write(teamId, actor, { ...(existing?.active ? existing : {}), ...supplied } as ManagerPlanningSettingsInput);
  }

  async replace(teamId: string, actor: string, input: ManagerPlanningSettingsInput) {
    return this.write(teamId, actor, input);
  }

  private write(teamId: string, actor: string, values: ManagerPlanningSettingsInput) {
    const existing = this.rows.get(teamId);
    const now = new Date().toISOString();
    const row: ManagerPlanningSettings = {
      planningStartDate: values.planningStartDate,
      planningEndDate: values.planningEndDate,
      hoursPerWorkday: values.hoursPerWorkday,
      workdaysPerWeek: values.workdaysPerWeek,
      targetWorkItemId: values.targetWorkItemId,
      targetDate: values.targetDate,
      currentSprintName: values.currentSprintName,
      reason: values.reason,
      id: existing?.id ?? randomUUID(),
      teamId,
      actor,
      revision: (existing?.revision ?? 0) + 1,
      active: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    this.rows.set(teamId, row);
    return structuredClone(row);
  }

  async revoke(teamId: string, actor: string) {
    const existing = this.rows.get(teamId);
    if (!existing) return undefined;
    const row: ManagerPlanningSettings = {
      ...existing,
      actor,
      revision: existing.revision + 1,
      active: false,
      updatedAt: new Date().toISOString()
    };
    this.rows.set(teamId, row);
    return structuredClone(row);
  }
}

export class MemoryAuditLog implements AuditLog {
  readonly events: (AuditEventInput & { occurredAt: string })[] = [];

  async append(event: AuditEventInput) {
    this.events.push({ ...structuredClone(event), occurredAt: new Date().toISOString() });
  }

  async recent(teamId: string, limit: number) {
    return structuredClone(
      this.events
        .filter((event) => event.teamId === teamId)
        .slice(-limit)
        .reverse()
    );
  }

  async between(teamId: string, fromIso: string, toIso: string) {
    return structuredClone(
      this.events.filter((event) => event.teamId === teamId && event.occurredAt >= fromIso && event.occurredAt < toIso)
    );
  }
}

export class MemoryOutbox implements Outbox {
  readonly entries: (OutboxEntry & { dispatched: boolean; lastError?: string })[] = [];

  async enqueue(teamId: string, topic: PlannerTopic, payload: Record<string, unknown>) {
    this.entries.push({ id: String(this.entries.length + 1), teamId, topic, payload, attempts: 0, dispatched: false });
  }

  async claimPending(limit: number) {
    return this.entries
      .filter((entry) => !entry.dispatched)
      .slice(0, limit)
      .map(({ id, teamId, topic, payload, attempts }) => ({ id, teamId, topic, payload, attempts }));
  }

  async markDispatched(id: string) {
    const entry = this.entries.find((item) => item.id === id);
    if (entry) entry.dispatched = true;
  }

  async markFailed(id: string, error: string) {
    const entry = this.entries.find((item) => item.id === id);
    if (entry) {
      entry.attempts++;
      entry.lastError = error;
    }
  }
}

export class MemoryMessageBus implements MessageBus {
  readonly published: BusMessage[] = [];
  private readonly handlers = new Map<string, (message: BusMessage) => Promise<void>>();

  async publish(message: BusMessage) {
    // Mirrors Service Bus duplicate detection on message id.
    if (this.published.some((existing) => existing.id === message.id)) return;
    this.published.push(structuredClone(message));
    for (const [subscription, handler] of this.handlers) {
      if (subscriptionAccepts(subscription, message.topic)) await handler(structuredClone(message));
    }
  }

  async subscribe(subscription: string, handler: (message: BusMessage) => Promise<void>) {
    this.handlers.set(subscription, handler);
    return async () => {
      this.handlers.delete(subscription);
    };
  }
}

export class MemoryCache implements Cache {
  private readonly values = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(private readonly clock: Clock = Date.now) {}

  async get<T>(key: string) {
    const entry = this.values.get(key);
    if (!entry || entry.expiresAt <= this.clock()) return undefined;
    return structuredClone(entry.value) as T;
  }

  async set(key: string, value: unknown, ttlSeconds: number) {
    this.values.set(key, { value: structuredClone(value), expiresAt: this.clock() + ttlSeconds * 1000 });
  }
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly keys = new Map<string, number>();

  constructor(private readonly clock: Clock = Date.now) {}

  async claim(key: string, ttlSeconds: number) {
    const expiresAt = this.keys.get(key);
    if (expiresAt !== undefined && expiresAt > this.clock()) return false;
    this.keys.set(key, this.clock() + ttlSeconds * 1000);
    return true;
  }

  async release(key: string) {
    this.keys.delete(key);
  }
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly clock: Clock = Date.now) {}

  async hit(key: string, limit: number, windowSeconds: number) {
    const now = this.clock();
    const window = this.windows.get(key);
    const current = window && window.resetAt > now ? window : { count: 0, resetAt: now + windowSeconds * 1000 };
    current.count++;
    this.windows.set(key, current);
    return { allowed: current.count <= limit, remaining: Math.max(0, limit - current.count) };
  }
}

export class MemoryBlobStore implements BlobStore {
  private readonly blobs = new Map<string, Buffer>();

  async put(container: string, name: string, body: string | Buffer) {
    this.blobs.set(`${container}/${name}`, Buffer.from(body));
  }

  async get(container: string, name: string) {
    return this.blobs.get(`${container}/${name}`);
  }

  async exists(container: string, name: string) {
    return this.blobs.has(`${container}/${name}`);
  }
}

export class MemoryLearningStore implements LearningStore {
  readonly predictionLog: ForecastPrediction[] = [];
  readonly outcomeLog: DeliveryOutcome[] = [];

  async recordPrediction(prediction: ForecastPrediction) {
    const duplicate = this.predictionLog.some(
      (entry) =>
        entry.teamId === prediction.teamId &&
        entry.epicId === prediction.epicId &&
        entry.inputHash === prediction.inputHash &&
        entry.engineVersion === prediction.engineVersion
    );
    if (duplicate) return false;
    this.predictionLog.push(structuredClone(prediction));
    return true;
  }

  async recordOutcome(outcome: DeliveryOutcome) {
    if (this.outcomeLog.some((entry) => entry.teamId === outcome.teamId && entry.epicId === outcome.epicId)) {
      return false;
    }
    this.outcomeLog.push(structuredClone(outcome));
    return true;
  }

  async predictions(teamId: string, epicId?: string) {
    return structuredClone(
      this.predictionLog
        .filter((entry) => entry.teamId === teamId && (!epicId || entry.epicId === epicId))
        .sort((left, right) => left.asOfDate.localeCompare(right.asOfDate))
    );
  }

  async outcomes(teamId: string) {
    return structuredClone(this.outcomeLog.filter((entry) => entry.teamId === teamId));
  }
}

/** All-in-one local mode and tests: every port in process memory. */
export function createMemoryDataPlatform(clock: Clock = Date.now): DataPlatform {
  return {
    kind: 'memory',
    datasets: new MemoryDatasetStore(),
    managerLeaves: new MemoryManagerLeaveStore(),
    managerMembership: new MemoryManagerMembershipStore(),
    managerPlanning: new MemoryManagerPlanningSettingsStore(),
    audit: new MemoryAuditLog(),
    learning: new MemoryLearningStore(),
    outbox: new MemoryOutbox(),
    bus: new MemoryMessageBus(),
    cache: new MemoryCache(clock),
    idempotency: new MemoryIdempotencyStore(clock),
    rateLimiter: new MemoryRateLimiter(clock),
    blobs: new MemoryBlobStore(),
    relay: new MemoryRelayStore(),
    close: async () => undefined
  };
}

export const newMessageId = () => randomUUID();
