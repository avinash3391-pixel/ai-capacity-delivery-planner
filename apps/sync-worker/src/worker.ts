import { createHash } from 'node:crypto';
import type { PlanningDatasetProvider } from '@planner/connectors';
import {
  dispatchOutbox,
  ENGINE_VERSION,
  feedbackSummary,
  PlanSnapshotService,
  SyncingDatasetProvider,
  type AlertDelivery,
  type BusMessage,
  type DataPlatform,
  type WeeklyDigest
} from '@planner/data';
import type { DeliveryPlan, Risk } from '@planner/domain';
import { calibrationReport, observedEpicCompletion } from '@planner/planning';
import { traced } from '@planner/platform';

export interface PlanAlert {
  teamId: string;
  epicId: string;
  severity: Risk['severity'];
  message: string;
}

/** Destination for proactive alerts; by default they go through the outbox to the Teams bot (alerts.deliver). */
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
  /** Deliver alerts and the weekly digest (FEATURE_PROACTIVE_ALERTS); alerts are evaluated and audited either way. */
  proactive?: boolean;
  /** Re-indexes team documents (knowledge.ingest events and the daily schedule). */
  ingestKnowledge?: () => Promise<unknown>;
}

export function alertsFor(plan: DeliveryPlan, teamId: string): PlanAlert[] {
  return plan.risks
    .filter((risk) => risk.severity === 'HIGH')
    .map((risk) => ({ teamId, epicId: plan.epicId, severity: risk.severity, message: risk.message }));
}

/** ISO-8601 week label (e.g. 2026-W47) used to send one digest per team per week. */
export function isoWeek(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const ALERT_REPEAT_SECONDS = 7 * 86_400;
const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);

export function createSyncWorker(options: SyncWorkerOptions) {
  const { platform, teamId, epicId } = options;
  const syncing = new SyncingDatasetProvider(options.live, platform.datasets, platform.outbox, teamId, options.source);
  const plans = new PlanSnapshotService(platform.cache);
  const proactive = options.proactive ?? true;
  const alertSink: AlertSink = options.alerts ?? {
    send: async (alerts) => {
      const payload: AlertDelivery = {
        epicId,
        alerts: alerts.map((alert) => ({ severity: alert.severity, message: alert.message }))
      };
      await platform.outbox.enqueue(teamId, 'alerts.deliver', { ...payload });
    }
  };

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
      await recordLearning(latest.inputHash, latest.dataset, plan);
      await platform.outbox.enqueue(teamId, 'alerts.evaluate', { inputHash: latest.inputHash });
    }
    return plan;
  }

  /** Learning loop: one prediction per dataset, and the first observed completion of the epic. */
  async function recordLearning(
    inputHash: string,
    dataset: Parameters<typeof observedEpicCompletion>[0],
    plan: DeliveryPlan
  ) {
    await platform.learning.recordPrediction({
      teamId,
      epicId,
      inputHash,
      engineVersion: ENGINE_VERSION,
      asOfDate: dataset.asOfDate ?? new Date().toISOString().slice(0, 10),
      targetDate: plan.targetDate,
      predictedCompletion: plan.schedule?.completionDate,
      p50: plan.forecast?.p50,
      p85: plan.forecast?.p85,
      verdict: plan.health
    });
    const completedDate = observedEpicCompletion(dataset, epicId);
    if (completedDate && (await platform.learning.recordOutcome({ teamId, epicId, completedDate }))) {
      await platform.audit.append({
        teamId,
        actor: 'sync-worker',
        action: 'delivery.completed',
        subject: epicId,
        details: { completedDate }
      });
    }
  }

  async function evaluateAlerts(inputHash: string) {
    const latest = await platform.datasets.latestDataset(teamId);
    if (!latest || latest.inputHash !== inputHash) return [];
    const { plan } = await plans.getOrBuild(teamId, latest.inputHash, latest.dataset, epicId, {
      includeForecast: true
    });
    const alerts = alertsFor(plan, teamId);
    // The same alert is sent at most once a week, however often the plan is recomputed.
    const fresh: PlanAlert[] = [];
    for (const alert of proactive ? alerts : []) {
      if (await platform.idempotency.claim(`alert:${teamId}:${fingerprint(alert.message)}`, ALERT_REPEAT_SECONDS)) {
        fresh.push(alert);
      }
    }
    if (fresh.length) await alertSink.send(fresh);
    await platform.audit.append({
      teamId,
      actor: 'sync-worker',
      action: 'alerts.evaluated',
      subject: epicId,
      details: { count: alerts.length, sent: fresh.length }
    });
    return fresh;
  }

  /** Monday 08:00 UTC or later: one digest per team per ISO week, delivered to Teams through the outbox. */
  async function weeklyDigest(now = new Date()): Promise<WeeklyDigest | undefined> {
    if (!proactive || now.getUTCDay() !== 1 || now.getUTCHours() < 8) return undefined;
    const latest = await platform.datasets.latestDataset(teamId);
    if (!latest) return undefined;
    const week = isoWeek(now);
    const key = `digest:${teamId}:${week}`;
    if (!(await platform.idempotency.claim(key, 8 * 86_400))) return undefined;
    try {
      const { plan } = await plans.getOrBuild(teamId, latest.inputHash, latest.dataset, epicId, {
        includeForecast: true
      });
      const calibration = calibrationReport(
        await platform.learning.predictions(teamId, epicId),
        await platform.learning.outcomes(teamId)
      );
      const feedback = await feedbackSummary(
        platform.audit,
        teamId,
        new Date(now.getTime() - 7 * 86_400_000).toISOString(),
        now.toISOString()
      );
      const severityRank = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
      const digest: WeeklyDigest = {
        week,
        teamName: plan.teamName,
        epicId,
        targetDate: plan.targetDate,
        completionDate: plan.schedule?.completionDate,
        health: plan.health,
        riskIndex: plan.healthScore,
        shortfallHours: plan.feasibility.shortfallHours,
        risks: [...plan.risks]
          .sort((left, right) => severityRank[left.severity] - severityRank[right.severity])
          .slice(0, 3)
          .map((risk) => ({ severity: risk.severity, message: risk.message })),
        recommendations: plan.recommendations.slice(0, 2).map((recommendation) => recommendation.title),
        calibration: {
          status: calibration.status,
          predictions: calibration.predictions,
          p85Coverage: calibration.p85Coverage
        },
        feedback: { positive: feedback.positive, negative: feedback.negative }
      };
      await platform.outbox.enqueue(teamId, 'digest.deliver', { ...digest });
      return digest;
    } catch (error) {
      await platform.idempotency.release(key);
      throw error;
    }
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

  return { reconcile, recompute, evaluateAlerts, weeklyDigest, handle };
}

export type SyncWorker = ReturnType<typeof createSyncWorker>;
