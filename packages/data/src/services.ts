import type { PlanningDatasetProvider } from '@planner/connectors';
import type { DeliveryPlan, PlanningDataset } from '@planner/domain';
import { buildDeliveryPlan, type DeliveryPlanOptions } from '@planner/planning';
import type { Cache, DatasetStore, MessageBus, Outbox } from './ports.js';
import { planCacheKey } from './snapshots.js';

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
