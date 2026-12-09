import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { mockPlanningDataset } from '@planner/fixtures';
import { loadConfig } from '@planner/platform';
import { calculateTeamCapacity } from '@planner/planning';
import {
  AUDIT_EXPORT_CONTAINER,
  createDataPlatform,
  createMemoryDataPlatform,
  datasetHash,
  dispatchOutbox,
  exportAuditDay,
  ManagerLeaveDatasetProvider,
  ManagerRosterDatasetProvider,
  MemoryCache,
  MemoryIdempotencyStore,
  MemoryOutbox,
  MemoryRateLimiter,
  PlanSnapshotService,
  StorePlanningDatasetProvider,
  SyncingDatasetProvider,
  type BusMessage,
  type MemoryAuditLog,
  type MessageBus
} from '../src/index.js';

describe('snapshot hashing', () => {
  it('ignores key order and refresh timestamps but not content', () => {
    const reordered = Object.fromEntries(Object.entries(mockPlanningDataset).reverse()) as typeof mockPlanningDataset;
    const refreshed = { ...mockPlanningDataset, sourceTimestamps: { mock: '2026-11-21T00:00:00Z' } };
    const changed = structuredClone(mockPlanningDataset);
    changed.workItems[1].remainingHours += 1;

    expect(datasetHash(reordered)).toBe(datasetHash(mockPlanningDataset));
    expect(datasetHash(refreshed)).toBe(datasetHash(mockPlanningDataset));
    expect(datasetHash(changed)).not.toBe(datasetHash(mockPlanningDataset));
  });
});

describe('manager planning stores', () => {
  it('creates and revokes editable planning settings', async () => {
    const platform = createMemoryDataPlatform();
    await platform.managerPlanning.save('phoenix', 'manager-1', {
      planningStartDate: '2026-11-23',
      planningEndDate: '2026-12-06',
      hoursPerWorkday: 7,
      workdaysPerWeek: 5,
      reason: 'Adjusted sprint plan'
    });
    expect(await platform.managerPlanning.get('phoenix')).toMatchObject({ revision: 1, hoursPerWorkday: 7 });
    await platform.managerPlanning.revoke('phoenix', 'manager-1');
    expect(await platform.managerPlanning.get('phoenix')).toBeUndefined();
  });

  it('creates, updates, reconciles and revokes team-scoped overrides', async () => {
    const platform = createMemoryDataPlatform();
    const created = await platform.managerLeaves.save('phoenix', 'manager-1', {
      employeeId: 'resource-b',
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      hoursPerDay: 8,
      reason: 'Reported verbally to manager'
    });
    const updated = await platform.managerLeaves.save('phoenix', 'manager-1', {
      ...created,
      endDate: '2026-12-04'
    });

    expect(updated).toMatchObject({ id: created.id, revision: 2, endDate: '2026-12-04', active: true });
    await platform.managerLeaves.reconcile('phoenix', created.id, 'sync-worker');
    expect(await platform.managerLeaves.list('phoenix', 'resource-b')).toEqual([
      expect.objectContaining({ reconciled: true, revision: 3 })
    ]);
    await platform.managerLeaves.revoke('phoenix', created.id, 'manager-1');
    expect(await platform.managerLeaves.list('phoenix')).toEqual([]);
    expect(await platform.managerLeaves.list('other')).toEqual([]);
  });
});

describe('store-backed providers', () => {
  it('applies manager leave to the effective dataset and capacity', async () => {
    const platform = createMemoryDataPlatform();
    await platform.managerLeaves.save('phoenix', 'manager-1', {
      employeeId: 'resource-b',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      hoursPerDay: 8,
      reason: 'Reported verbally to manager'
    });
    const provider = new ManagerLeaveDatasetProvider(
      new MockPlanningDatasetProvider(),
      platform.managerLeaves
    );
    const baseline = calculateTeamCapacity(mockPlanningDataset);
    const effective = await provider.getDataset();
    const employee = effective.employees.find((entry) => entry.id === 'resource-b');

    expect(employee?.leavePeriods).toContainEqual(
      expect.objectContaining({ kind: 'MANAGER', reason: 'Reported verbally to manager' })
    );
    expect(calculateTeamCapacity(effective).totals.netCapacityHours).toBeLessThan(
      baseline.totals.netCapacityHours
    );
  });

  it('includes and excludes connector-known members without changing the source', async () => {
    const platform = createMemoryDataPlatform();
    const source = new MockPlanningDatasetProvider();
    await platform.managerMembership.save('phoenix', 'manager-1', {
      employeeId: 'resource-b',
      action: 'EXCLUDE',
      reason: 'Temporarily allocated elsewhere'
    });
    const provider = new ManagerRosterDatasetProvider(source, platform.managerMembership);
    const excluded = await provider.getDataset();
    expect(excluded.employees.some((employee) => employee.id === 'resource-b')).toBe(false);

    const override = await platform.managerMembership.list('phoenix', 'resource-b');
    await platform.managerMembership.revoke('phoenix', override[0].id, 'manager-1');
    const restored = await provider.getDataset();
    expect(restored.employees.some((employee) => employee.id === 'resource-b')).toBe(true);
    expect((await source.getDataset()).employees.some((employee) => employee.id === 'resource-b')).toBe(true);
  });

  it('stores each distinct dataset once and announces it through the outbox', async () => {
    const platform = createMemoryDataPlatform();
    const syncing = new SyncingDatasetProvider(
      new MockPlanningDatasetProvider(),
      platform.datasets,
      platform.outbox,
      'phoenix',
      'MOCK'
    );

    await syncing.getDataset();
    await syncing.getDataset();
    const pending = await platform.outbox.claimPending(10);

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ topic: 'snapshot.recompute', teamId: 'phoenix' });
    await expect(new StorePlanningDatasetProvider(platform.datasets, 'phoenix').getDataset()).resolves.toMatchObject({
      teamName: 'Team Phoenix'
    });
    await expect(new StorePlanningDatasetProvider(platform.datasets, 'other').getDataset()).rejects.toThrow(
      'No planning snapshot'
    );
  });

  it('caches plans by input hash and engine version', async () => {
    const service = new PlanSnapshotService(new MemoryCache());
    const hash = datasetHash(mockPlanningDataset);

    const first = await service.getOrBuild('phoenix', hash, mockPlanningDataset, 'PDS-117632');
    const second = await service.getOrBuild('phoenix', hash, mockPlanningDataset, 'PDS-117632');

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.plan.schedule?.completionDate).toBe('2026-12-21');
  });
});

describe('outbox delivery', () => {
  it('publishes pending entries once and retries failures', async () => {
    const outbox = new MemoryOutbox();
    const delivered: BusMessage[] = [];
    let failNext = true;
    const bus: MessageBus = {
      async publish(message) {
        if (failNext) {
          failNext = false;
          throw new Error('transient');
        }
        delivered.push(message);
      },
      subscribe: async () => async () => undefined
    };
    await outbox.enqueue('phoenix', 'alerts.evaluate', { reason: 'test' });

    expect(await dispatchOutbox(outbox, bus)).toEqual({ dispatched: 0, failed: 1 });
    expect(outbox.entries[0]).toMatchObject({ attempts: 1, lastError: 'transient', dispatched: false });
    expect(await dispatchOutbox(outbox, bus)).toEqual({ dispatched: 1, failed: 0 });
    expect(await dispatchOutbox(outbox, bus)).toEqual({ dispatched: 0, failed: 0 });
    expect(delivered).toEqual([
      { id: 'outbox-1', topic: 'alerts.evaluate', teamId: 'phoenix', payload: { reason: 'test' } }
    ]);
  });

  it('de-duplicates redelivered message ids on the in-memory bus', async () => {
    const platform = createMemoryDataPlatform();
    const received: string[] = [];
    await platform.bus.subscribe('alerts', async (message) => {
      received.push(message.id);
    });
    const message: BusMessage = { id: 'm1', topic: 'alerts.evaluate', teamId: 'phoenix', payload: {} };

    await platform.bus.publish(message);
    await platform.bus.publish(message);

    expect(received).toEqual(['m1']);
  });
});

describe('cache, idempotency and rate limits', () => {
  it('expires entries by TTL and limits by window', async () => {
    let now = 0;
    const clock = () => now;
    const cache = new MemoryCache(clock);
    const idempotency = new MemoryIdempotencyStore(clock);
    const limiter = new MemoryRateLimiter(clock);

    await cache.set('k', { value: 1 }, 10);
    expect(await cache.get('k')).toEqual({ value: 1 });
    expect(await idempotency.claim('request-1', 10)).toBe(true);
    expect(await idempotency.claim('request-1', 10)).toBe(false);
    expect((await limiter.hit('user', 2, 60)).allowed).toBe(true);
    expect((await limiter.hit('user', 2, 60)).allowed).toBe(true);
    expect((await limiter.hit('user', 2, 60)).allowed).toBe(false);

    now = 61_000;
    expect(await cache.get('k')).toBeUndefined();
    expect(await idempotency.claim('request-1', 10)).toBe(true);
    expect((await limiter.hit('user', 2, 60)).allowed).toBe(true);
  });

  it('uses memory adapters unless a database is configured', async () => {
    const platform = await createDataPlatform(loadConfig({}));
    expect(platform.kind).toBe('memory');
    expect(() => loadConfig({ DATA_STORE: 'postgres' })).toThrow('DATABASE_URL is required');
  });
});

describe('audit export', () => {
  it('writes one UTC day of team events once as JSON Lines', async () => {
    const platform = createMemoryDataPlatform();
    const audit = platform.audit as MemoryAuditLog;
    audit.events.push(
      { teamId: 'phoenix', actor: 'u1', action: 'tool.add_jira_comment', occurredAt: '2026-11-18T23:59:59.000Z' },
      { teamId: 'phoenix', actor: 'u1', action: 'assistant.feedback', occurredAt: '2026-11-19T08:00:00.000Z' },
      { teamId: 'other', actor: 'u2', action: 'assistant.feedback', occurredAt: '2026-11-19T09:00:00.000Z' },
      { teamId: 'phoenix', actor: 'u3', action: 'plan.recomputed', occurredAt: '2026-11-20T00:00:00.000Z' }
    );

    const first = await exportAuditDay(platform.audit, platform.blobs, 'phoenix', '2026-11-19');
    expect(first).toEqual({ name: 'phoenix/2026-11-19.jsonl', events: 1, written: true });
    const lines = String(await platform.blobs.get(AUDIT_EXPORT_CONTAINER, first.name))
      .trim()
      .split('\n');
    expect(lines.map((line) => (JSON.parse(line) as { action: string }).action)).toEqual(['assistant.feedback']);
    expect((await exportAuditDay(platform.audit, platform.blobs, 'phoenix', '2026-11-19')).written).toBe(false);
  });
});
