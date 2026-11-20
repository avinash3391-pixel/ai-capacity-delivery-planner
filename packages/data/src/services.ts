import type { PlanningDatasetProvider } from '@planner/connectors';
import type { DeliveryPlan, PlanningDataset } from '@planner/domain';
import { buildDeliveryPlan, type DeliveryPlanOptions } from '@planner/planning';
import type { AuditLog, BlobStore, Cache, DatasetStore, MessageBus, Outbox } from './ports.js';
import { planCacheKey } from './snapshots.js';

export const AUDIT_EXPORT_CONTAINER = 'audit-export';

/** Assistant feedback (thumbs up/down audited as assistant.feedback) in a time window, with negatives by intent. */
export async function feedbackSummary(
  audit: AuditLog,
  teamId: string,
  fromIso: string,
  toIso: string
): Promise<{ positive: number; negative: number; negativeByIntent: Record<string, number> }> {
  const events = (await audit.between(teamId, fromIso, toIso)).filter((event) => event.action === 'assistant.feedback');
  const negative = events.filter((event) => event.details?.rating !== 1);
  const negativeByIntent: Record<string, number> = {};
  for (const event of negative) {
    const intent = event.subject ?? 'unknown';
    negativeByIntent[intent] = (negativeByIntent[intent] ?? 0) + 1;
  }
  return { positive: events.length - negative.length, negative: negative.length, negativeByIntent };
}

/**
 * Writes one UTC day of a team's audit events as JSON Lines to a write-once container (immutability policy in infra).
 * Existing day files are never rewritten, so re-runs are safe.
 */
export async function exportAuditDay(
  audit: AuditLog,
  blobs: BlobStore,
  teamId: string,
  day: string
): Promise<{ name: string; events: number; written: boolean }> {
  const name = `${teamId}/${day}.jsonl`;
  if (await blobs.exists(AUDIT_EXPORT_CONTAINER, name)) return { name, events: 0, written: false };
  const start = new Date(`${day}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const events = await audit.between(teamId, start.toISOString(), end.toISOString());
  const body = events.map((event) => JSON.stringify(event)).join('\n');
  await blobs.put(AUDIT_EXPORT_CONTAINER, name, body ? `${body}\n` : '', 'application/x-ndjson');
  return { name, events: events.length, written: true };
}

const MAX_ATTEMPTS = 10;

/** Publishes pending outbox rows; message id = outbox id, so redelivery is de-duplicated by the bus. */
export async function dispatchOutbox(outbox: Outbox, bus: MessageBus, limit = 50) {
  let dispatched = 0;
  let failed = 0;
  for (const entry of await outbox.claimPending(limit)) {
    if (entry.attempts >= MAX_ATTEMPTS) continue;
    try {
      await bus.publish({ id: `outbox-${entry.id}`, topic: entry.topic, teamId: entry.teamId, payload: entry.payload });
      await outbox.markDispatched(entry.id);
      dispatched++;
    } catch (error) {
      await outbox.markFailed(entry.id, error instanceof Error ? error.message : String(error));
      failed++;
    }
  }
  return { dispatched, failed };
}

/** Serves the latest stored snapshot; the sync worker keeps it current. */
export class StorePlanningDatasetProvider implements PlanningDatasetProvider {
  constructor(
    private readonly store: DatasetStore,
    private readonly teamId: string
  ) {}

  async getDataset(): Promise<PlanningDataset> {
    const latest = await this.store.latestDataset(this.teamId);
    if (!latest) throw new Error(`No planning snapshot is stored for team ${this.teamId} yet.`);
    return latest.dataset;
  }
}

/** Live-connector mode that also records each distinct dataset and announces it for recomputation. */
export class SyncingDatasetProvider implements PlanningDatasetProvider {
  constructor(
    private readonly live: PlanningDatasetProvider,
    private readonly store: DatasetStore,
    private readonly outbox: Outbox,
    private readonly teamId: string,
    private readonly source: string
  ) {}

  async getDataset(): Promise<PlanningDataset> {
    const dataset = await this.live.getDataset();
    const { snapshot, created } = await this.store.saveDataset(this.teamId, dataset, this.source);
    if (created) {
      await this.outbox.enqueue(this.teamId, 'snapshot.recompute', {
        datasetSnapshotId: snapshot.id,
        inputHash: snapshot.inputHash
      });
    }
    return dataset;
  }
}

export class PlanSnapshotService {
  constructor(
    private readonly cache: Cache,
    private readonly ttlSeconds = 900
  ) {}

  async getOrBuild(
    teamId: string,
    inputHash: string,
    dataset: PlanningDataset,
    epicId: string,
    options: DeliveryPlanOptions = {}
  ): Promise<{ plan: DeliveryPlan; cached: boolean }> {
    const key = planCacheKey(teamId, inputHash, epicId, options.targetDate);
    const cached = await this.cache.get<DeliveryPlan>(key);
    if (cached) return { plan: cached, cached: true };
    const plan = buildDeliveryPlan(dataset, epicId, options);
    await this.cache.set(key, plan, this.ttlSeconds);
    return { plan, cached: false };
  }
}
