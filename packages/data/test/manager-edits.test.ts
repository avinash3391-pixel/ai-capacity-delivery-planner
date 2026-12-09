import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import {
  createMemoryDataPlatform,
  ManagerEditError,
  ManagerEditService,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider
} from '../src/index.js';

function setup() {
  const platform = createMemoryDataPlatform();
  const datasets = new ManagerPlanningDatasetProvider(
    new ManagerLeaveDatasetProvider(
      new ManagerRosterDatasetProvider(new MockPlanningDatasetProvider(), platform.managerMembership),
      platform.managerLeaves
    ),
    platform.managerPlanning
  );
  return { platform, datasets, edits: new ManagerEditService(datasets, platform) };
}

describe('manager edit service', () => {
  it('adds a person from another team and undoes it exactly once', async () => {
    const { platform, datasets, edits } = setup();
    const added = await edits.apply('manager-1', { kind: 'INCLUDE_MEMBER', employeeId: 'resource-e' }, 'chat');
    expect(added.summary).toBe('Added Resource E (from atlas) to the Team Phoenix planning team.');
    expect((await datasets.getDataset()).employees.map((employee) => employee.id)).toContain('resource-e');

    await expect(edits.undo('manager-1', added.undoToken)).resolves.toEqual({ summary: `Undid: ${added.summary}` });
    expect((await datasets.getDataset()).employees.map((employee) => employee.id)).not.toContain('resource-e');
    await expect(edits.undo('manager-1', added.undoToken)).rejects.toThrow('already undone');
    expect((await platform.audit.recent('phoenix', 2)).map((event) => event.action)).toEqual([
      'manager_edit.undone',
      'manager_membership.included'
    ]);
  });

  it('refuses to undo a change that was modified afterwards', async () => {
    const { edits } = setup();
    const added = await edits.apply('manager-1', { kind: 'INCLUDE_MEMBER', employeeId: 'resource-e' });
    await edits.apply('manager-2', { kind: 'EXCLUDE_MEMBER', employeeId: 'resource-e' });
    const error = await edits.undo('manager-1', added.undoToken).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ManagerEditError);
    expect((error as ManagerEditError).code).toBe('CONFLICT');
  });

  it('restores the exact previous planning inputs and never revives reverted values', async () => {
    const { platform, edits } = setup();
    await edits.apply('manager-1', { kind: 'SAVE_PLANNING', hoursPerWorkday: 7 });
    const target = await edits.apply('manager-1', {
      kind: 'SAVE_PLANNING',
      targetWorkItemId: 'PDS-117632',
      targetDate: '2026-12-20'
    });
    expect(await platform.managerPlanning.get('phoenix')).toMatchObject({ hoursPerWorkday: 7, targetDate: '2026-12-20' });

    await edits.undo('manager-1', target.undoToken);
    const restored = await platform.managerPlanning.get('phoenix');
    expect(restored).toMatchObject({ hoursPerWorkday: 7 });
    expect(restored?.targetDate).toBeUndefined();

    await edits.apply('manager-1', { kind: 'REVERT_PLANNING' });
    await edits.apply('manager-1', { kind: 'SAVE_PLANNING', workdaysPerWeek: 4 });
    expect(await platform.managerPlanning.get('phoenix')).toMatchObject({ workdaysPerWeek: 4, hoursPerWorkday: undefined });
  });

  it('records, validates and cancels manager-reported leave', async () => {
    const { datasets, edits } = setup();
    await expect(
      edits.apply('manager-1', { kind: 'SAVE_LEAVE', employeeId: 'resource-b', startDate: '2026-12-05', endDate: '2026-12-01' })
    ).rejects.toThrow('startDate must not be after endDate');
    const saved = await edits.apply('manager-1', { kind: 'SAVE_LEAVE', employeeId: 'resource-b', startDate: '2026-12-01' });
    expect(saved.summary).toBe('Recorded leave for Resource B: Dec 1.');
    const resourceB = (await datasets.getDataset()).employees.find((employee) => employee.id === 'resource-b');
    expect(resourceB?.leavePeriods).toContainEqual(expect.objectContaining({ kind: 'MANAGER', startDate: '2026-12-01' }));

    const cancelled = await edits.apply('manager-1', { kind: 'REVOKE_LEAVE', id: saved.record.id });
    expect(cancelled.summary).toBe('Cancelled manager-reported leave for Resource B: Dec 1.');
    await expect(edits.apply('manager-1', { kind: 'EXCLUDE_MEMBER', employeeId: 'resource-e' })).rejects.toThrow(
      'not in the planning team'
    );
  });
});
