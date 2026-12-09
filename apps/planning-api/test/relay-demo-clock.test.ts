import { describe, expect, it } from 'vitest';
import { MemoryAuditLog, MemoryRelayStore, RelayService, type RelayActor } from '@planner/data';
import { createRelayCalendar, createRelayNetwork } from '@planner/fixtures';
import { loadConfig } from '@planner/platform';
import { createRelayClock } from '../src/relay-clock.js';

describe('Relay mock demo date', () => {
  it('keeps the seeded 10 Dec snapshot fixed even as wall-clock time advances', async () => {
    const config = loadConfig({ DATA_SOURCE: 'mock', DATA_STORE: 'memory', DEMO_AS_OF_DATE: '2026-12-10' });
    let wallTime = new Date('2026-12-11T12:00:00Z');
    const clock = createRelayClock(config.demoAsOfDate, () => wallTime);
    const asOf = clock().toISOString().slice(0, 10);
    const relay = new RelayService({
      store: new MemoryRelayStore(),
      calendar: createRelayCalendar(asOf),
      seed: () => createRelayNetwork(asOf),
      audit: new MemoryAuditLog(),
      clock
    });
    const actor: RelayActor = { userId: 'phoenix-lead', roles: ['MANAGER'], teamIds: ['phoenix'] };
    const first = await relay.workspaceView(actor, 'phoenix');
    expect(first.workspace.asOf).toBe('2026-12-10');
    expect(first.calendar.sprints[0]).toMatchObject({ id: 43, start: '2026-12-10', end: '2026-12-23' });
    expect(first.workspace.requirements.find((entry) => entry.id === 'AHA-101')?.target).toBe('2027-01-15');
    wallTime = new Date('2026-12-20T12:00:00Z');
    const later = await relay.workspaceView(actor, 'phoenix');
    expect(later.workspace.asOf).toBe(first.workspace.asOf);
    expect(later.perSprint[43].totals).toEqual(first.perSprint[43].totals);
    const preview = await relay.previewScenario(actor, 'phoenix', {
      memberId: 'priya',
      start: '2026-12-10',
      end: '2026-12-16'
    });
    expect(preview.lostHours).toBe(30);
  });

  it('continues to use the live system clock when the override is unset', () => {
    let wallTime = new Date('2026-12-10T12:00:00Z');
    const clock = createRelayClock(undefined, () => wallTime);
    expect(clock().toISOString()).toBe('2026-12-10T12:00:00.000Z');
    wallTime = new Date('2026-12-11T12:00:00Z');
    expect(clock().toISOString()).toBe('2026-12-11T12:00:00.000Z');
  });
});
