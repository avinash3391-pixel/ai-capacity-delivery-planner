import type { PlanningDatasetProvider } from '@planner/connectors';
import type { DeliveryPlan, PlanningDataset } from '@planner/domain';
import { buildDeliveryPlan, type DeliveryPlanOptions } from '@planner/planning';
import type {
  AuditLog,
  BlobStore,
  Cache,
  DatasetStore,
  ManagerLeaveStore,
  ManagerMembershipStore,
  ManagerPlanningSettingsStore,
  MessageBus,
  Outbox
} from './ports.js';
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

/** Overlays manager-owned leave onto connector data without writing to the source system. */
export class ManagerLeaveDatasetProvider implements PlanningDatasetProvider {
  constructor(
    private readonly source: PlanningDatasetProvider,
    private readonly managerLeaves: ManagerLeaveStore,
    private readonly reconciler = 'planner-reconciliation'
  ) {}

  async listAvailableEmployees() {
    return this.source.listAvailableEmployees
      ? this.source.listAvailableEmployees()
      : (await this.source.getDataset()).employees;
  }

  async getDataset(): Promise<PlanningDataset> {
    const dataset = await this.source.getDataset();
    const overrides = await this.managerLeaves.list(dataset.teamId);
    const reconciled = new Set<string>();
    const employees = dataset.employees.map((employee) => {
      const employeeOverrides = overrides.filter((override) => override.employeeId === employee.id && !override.reconciled);
      const leavePeriods = [...(employee.leavePeriods ?? [])];
      for (const override of employeeOverrides) {
        const alreadyReported = leavePeriods.some(
          (period) =>
            period.kind === 'APPROVED' &&
            period.startDate <= override.startDate &&
            period.endDate >= override.endDate
        );
        if (alreadyReported) {
          reconciled.add(override.id);
          continue;
        }
        leavePeriods.push({
          id: override.id,
          startDate: override.startDate,
          endDate: override.endDate,
          kind: 'MANAGER',
          hoursPerDay: override.hoursPerDay,
          reason: override.reason,
          source: { system: 'CONFIG', recordId: override.id, kind: 'CONFIGURED' }
        });
      }
      return { ...employee, leavePeriods };
    });
    for (const id of reconciled) await this.managerLeaves.reconcile(dataset.teamId, id, this.reconciler);
    return { ...dataset, employees };
  }
}

/** Applies editable manager planning dates and working assumptions to the effective dataset. */
export class ManagerPlanningDatasetProvider implements PlanningDatasetProvider {
  constructor(
    private readonly source: PlanningDatasetProvider,
    private readonly managerPlanning: ManagerPlanningSettingsStore
  ) {}

  async listAvailableEmployees() {
    return this.source.listAvailableEmployees
      ? this.source.listAvailableEmployees()
      : (await this.source.getDataset()).employees;
  }

  async getDataset(): Promise<PlanningDataset> {
    const dataset = await this.source.getDataset();
    const settings = await this.managerPlanning.get(dataset.teamId);
    if (!settings) return dataset;
    const current = dataset.planningWindow;
    const startDate = settings.planningStartDate ?? current?.startDate;
    const endDate = settings.planningEndDate ?? current?.endDate;
    const hoursPerWorkday = settings.hoursPerWorkday ?? current?.hoursPerWorkday;
    const workdaysPerWeek = settings.workdaysPerWeek ?? current?.workdaysPerWeek;
    const planningWindow =
      startDate && endDate && hoursPerWorkday && workdaysPerWeek && startDate <= endDate
        ? {
            startDate,
            endDate,
            hoursPerWorkday,
            workdaysPerWeek,
            capacityGranularity: current?.capacityGranularity ?? ('DAILY' as const)
          }
        : dataset.planningWindow;
    const workItems = settings.targetWorkItemId && settings.targetDate
      ? dataset.workItems.map((item) =>
          item.id === settings.targetWorkItemId ? { ...item, targetDate: settings.targetDate as string } : item
        )
      : dataset.workItems;
    return {
      ...dataset,
      planningWindow,
      workItems,
      currentSprintName: settings.currentSprintName ?? dataset.currentSprintName
    };
  }
}

/** Applies manager include/exclude decisions to the connector-derived team roster. */
export class ManagerRosterDatasetProvider implements PlanningDatasetProvider {
  constructor(
    private readonly source: PlanningDatasetProvider,
    private readonly managerMembership: ManagerMembershipStore
  ) {}

  async listAvailableEmployees() {
    const employees = this.source.listAvailableEmployees
      ? await this.source.listAvailableEmployees()
      : (await this.source.getDataset()).employees;
    return [...new Map(employees.map((employee) => [employee.id, employee])).values()];
  }

  async getDataset(): Promise<PlanningDataset> {
    const dataset = await this.source.getDataset();
    const overrides = await this.managerMembership.list(dataset.teamId);
    if (!overrides.length) return dataset;
    const available = new Map((await this.listAvailableEmployees()).map((employee) => [employee.id, employee]));
    const employees = new Map(dataset.employees.map((employee) => [employee.id, employee]));
    for (const override of overrides) {
      if (override.action === 'EXCLUDE') employees.delete(override.employeeId);
      else {
        const candidate = available.get(override.employeeId);
        if (candidate) employees.set(candidate.id, { ...candidate, teamId: dataset.teamId });
      }
    }
    return { ...dataset, employees: [...employees.values()] };
  }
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
