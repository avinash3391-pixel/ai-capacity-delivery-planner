import { execSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { mockPlanningDataset } from '@planner/fixtures';
import {
  dispatchOutbox,
  MemoryMessageBus,
  migrateDown,
  migrateUp,
  nearestWorkItems,
  PostgresAuditLog,
  PostgresDatasetStore,
  PostgresManagerLeaveStore,
  PostgresManagerMembershipStore,
  PostgresManagerPlanningSettingsStore,
  PostgresOutbox,
  upsertWorkItemEmbedding,
  withTeam
} from '../src/index.js';

function dockerAvailable(): boolean {
  if (process.env.SKIP_CONTAINER_TESTS === 'true') return false;
  try {
    execSync('docker info', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const vector = (hot: number) => Array.from({ length: 1536 }, (_, index) => (index === hot ? 1 : 0));

describe.skipIf(!dockerAvailable())('PostgreSQL store (Testcontainers)', () => {
  let pool: pg.Pool;
  let stop: () => Promise<unknown>;

  beforeAll(async () => {
    const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
    const container = await new PostgreSqlContainer('pgvector/pgvector:pg16').start();
    stop = () => container.stop();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    expect(await migrateUp(pool)).toEqual(['0001', '0002', '0003', '0004', '0005']);
    await pool.query('CREATE ROLE planner_app NOLOGIN');
    await pool.query('GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO planner_app');
    await pool.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO planner_app');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await stop?.();
  });

  it('stores datasets idempotently and returns the latest', async () => {
    const store = new PostgresDatasetStore(pool);
    const first = await store.saveDataset('phoenix', mockPlanningDataset, 'MOCK');
    const second = await store.saveDataset('phoenix', mockPlanningDataset, 'MOCK');

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect((await store.latestDataset('phoenix'))?.dataset.teamName).toBe('Team Phoenix');
  });

  it('persists manager leave, membership and planning settings', async () => {
    const leave = new PostgresManagerLeaveStore(pool);
    const membership = new PostgresManagerMembershipStore(pool);
    const planning = new PostgresManagerPlanningSettingsStore(pool);
    const createdLeave = await leave.save('phoenix', 'manager-1', {
      employeeId: 'resource-b',
      startDate: '2026-12-01',
      endDate: '2026-12-03',
      reason: 'Reported verbally'
    });
    await leave.reconcile('phoenix', createdLeave.id, 'sync-worker');
    await membership.save('phoenix', 'manager-1', {
      employeeId: 'resource-b',
      action: 'EXCLUDE',
      reason: 'Allocated elsewhere'
    });
    await planning.save('phoenix', 'manager-1', {
      planningStartDate: '2026-11-23',
      planningEndDate: '2026-12-11',
      reason: 'Manager supplied dates'
    });

    expect(await leave.list('phoenix')).toEqual([expect.objectContaining({ reconciled: true })]);
    expect(await membership.list('phoenix')).toEqual([expect.objectContaining({ action: 'EXCLUDE' })]);
    expect(await planning.get('phoenix')).toMatchObject({
      planningStartDate: '2026-11-23',
      planningEndDate: '2026-12-11'
    });
  });

  it('isolates teams with row-level security for application roles', async () => {
    const store = new PostgresDatasetStore(pool);
    await store.saveDataset('other-team', { ...mockPlanningDataset, teamId: 'other-team', teamName: 'Other' }, 'MOCK');

    const visible = await withTeam(pool, 'phoenix', async (client) => {
      await client.query('SET LOCAL ROLE planner_app');
      return (await client.query<{ team_id: string }>('SELECT DISTINCT team_id FROM dataset_snapshots')).rows;
    });
    expect(visible).toEqual([{ team_id: 'phoenix' }]);

    await expect(
      withTeam(pool, 'phoenix', async (client) => {
        await client.query('SET LOCAL ROLE planner_app');
        await client.query("INSERT INTO audit_events (team_id, actor, action) VALUES ('other-team', 'x', 'y')");
      })
    ).rejects.toThrow(/row-level security/);
  });

  it('keeps the audit log append-only', async () => {
    const audit = new PostgresAuditLog(pool);
    await audit.append({ teamId: 'phoenix', actor: 'tester', action: 'plan.viewed' });
    await expect(pool.query('DELETE FROM audit_events')).rejects.toThrow('append-only');
    const now = Date.now();
    const window = await audit.between(
      'phoenix',
      new Date(now - 60_000).toISOString(),
      new Date(now + 60_000).toISOString()
    );
    expect(window.map((event) => event.action)).toContain('plan.viewed');
  });

  it('finds the nearest work items by vector similarity', async () => {
    await upsertWorkItemEmbedding(pool, 'phoenix', 'TASK-4', 'h1', vector(1));
    await upsertWorkItemEmbedding(pool, 'phoenix', 'TASK-2', 'h2', vector(2));

    const [nearest] = await nearestWorkItems(pool, 'phoenix', vector(1), 1);
    expect(nearest).toMatchObject({ workItemId: 'TASK-4', distance: 0 });
  });

  it('delivers outbox entries through the bus', async () => {
    const outbox = new PostgresOutbox(pool);
    const bus = new MemoryMessageBus();
    await outbox.enqueue('phoenix', 'snapshot.recompute', { reason: 'test' });

    expect((await dispatchOutbox(outbox, bus)).dispatched).toBeGreaterThanOrEqual(1);
    expect(bus.published.some((message) => message.topic === 'snapshot.recompute')).toBe(true);
    expect(await outbox.claimPending(10)).toEqual([]);
  });

  it('migrates down and up again', async () => {
    await pool.query('REASSIGN OWNED BY planner_app TO CURRENT_USER');
    await pool.query('DROP OWNED BY planner_app');
    expect(await migrateDown(pool)).toEqual(['0005', '0004', '0003', '0002', '0001']);
    expect(await migrateUp(pool)).toEqual(['0001', '0002', '0003', '0004', '0005']);
  });
});
