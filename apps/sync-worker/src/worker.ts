import type { PlanningDatasetProvider } from '@planner/connectors';
import {
  dispatchOutbox,
  PlanSnapshotService,
  SyncingDatasetProvider,
  type BusMessage,
  type DataPlatform
} from '@planner/data';
import type { DeliveryPlan, Risk } from '@planner/domain';
import { traced } from '@planner/platform';

export interface PlanAlert {
  teamId: string;
  epicId: string;
  severity: Risk['severity'];
  message: string;
}

/** Destination for proactive alerts (Teams in production); kept as a port so evaluation is testable. */
export interface AlertSink {
  send(alerts: PlanAlert[]): Promise<void>;
}

export interface SyncWorkerOptions {
  platform: DataPlatform;
  live: PlanningDatasetProvider;
  teamId: string;
  epicId: string;
  source: string;
  alerts?: AlertSink;
  /** Re-indexes team documents (knowledge.ingest events and the daily schedule). */
  ingestKnowledge?: () => Promise<unknown>;
}

export function alertsFor(plan: DeliveryPlan, teamId: string): PlanAlert[] {
  return plan.risks
    .filter((risk) => risk.severity === 'HIGH')
    .map((risk) => ({ teamId, epicId: plan.epicId, severity: risk.severity, message: risk.message }));
}

export function createSyncWorker(options: SyncWorkerOptions) {
  const { platform, teamId, epicId } = options;
  const syncing = new SyncingDatasetProvider(options.live, platform.datasets, platform.outbox, teamId, options.source);
  const plans = new PlanSnapshotService(platform.cache);

  async function reconcile() {
    await syncing.getDataset();
    return dispatchOutbox(platform.outbox, platform.bus);
  }

  async function recompute() {
    const latest = await platform.datasets.latestDataset(teamId);
    if (!latest) return undefined;
    const { plan, cached } = await plans.getOrBuild(teamId, latest.inputHash, latest.dataset, epicId, {
      includeForecast: true
    });
    if (!cached) {
      await platform.blobs.put('plan-snapshots', `${teamId}/${latest.inputHash}.json`, JSON.stringify(plan));
      await platform.audit.append({
        teamId,
        actor: 'sync-worker',
        action: 'plan.recomputed',
        subject: epicId,
        details: { inputHash: latest.inputHash, completionDate: plan.schedule?.completionDate ?? null }
      });
      await platform.outbox.enqueue(teamId, 'alerts.evaluate', { inputHash: latest.inputHash });
    }
    return plan;
  }

  async function evaluateAlerts(inputHash: string) {
    const latest = await platform.datasets.latestDataset(teamId);
    if (!latest || latest.inputHash !== inputHash) return [];
    const { plan } = await plans.getOrBuild(teamId, latest.inputHash, latest.dataset, epicId, {
      includeForecast: true
    });
    const alerts = alertsFor(plan, teamId);
    if (alerts.length) await options.alerts?.send(alerts);
    await platform.audit.append({
      teamId,
      actor: 'sync-worker',
      action: 'alerts.evaluated',
      subject: epicId,
      details: { count: alerts.length }
    });
    return alerts;
  }

  /** Consumers are idempotent: a redelivered message id is processed once; a failed attempt frees its claim. */
  async function handle(message: BusMessage) {
    if (message.teamId !== teamId) return;
    const key = `bus:${message.id}`;
    if (!(await platform.idempotency.claim(key, 86_400))) return;
    await traced(`worker ${message.topic}`, { 'messaging.message.id': message.id }, async () => {
      try {
        switch (message.topic) {
          case 'source.changed':
            await reconcile();
            break;
          case 'snapshot.recompute':
            await recompute();
            break;
          case 'alerts.evaluate':
            await evaluateAlerts(String(message.payload.inputHash ?? ''));
            break;
          case 'knowledge.ingest':
            await options.ingestKnowledge?.();
            break;
          default:
            break;
        }
        await dispatchOutbox(platform.outbox, platform.bus);
      } catch (error) {
        await platform.idempotency.release(key);
        throw error;
      }
    });
  }

  return { reconcile, recompute, evaluateAlerts, handle };
}

export type SyncWorker = ReturnType<typeof createSyncWorker>;
