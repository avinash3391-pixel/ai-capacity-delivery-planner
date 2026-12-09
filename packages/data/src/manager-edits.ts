import { randomUUID } from 'node:crypto';
import type { PlanningDatasetProvider } from '@planner/connectors';
import {
  managerLeaveInputSchema,
  managerMembershipInputSchema,
  managerPlanningInputSchema,
  type Employee,
  type ManagerEditOperation,
  type PlanningDataset
} from '@planner/domain';
import { formatShortDate } from '@planner/planning';
import type {
  AuditLog,
  Cache,
  ManagerLeaveInput,
  ManagerLeaveOverride,
  ManagerLeaveStore,
  ManagerMembershipInput,
  ManagerMembershipOverride,
  ManagerMembershipStore,
  ManagerPlanningSettings,
  ManagerPlanningSettingsInput,
  ManagerPlanningSettingsStore
} from './ports.js';

export class ManagerEditError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'NOT_FOUND' | 'CONFLICT',
    message: string
  ) {
    super(message);
    this.name = 'ManagerEditError';
  }
}

export interface ManagerEditPorts {
  managerLeaves: ManagerLeaveStore;
  managerMembership: ManagerMembershipStore;
  managerPlanning: ManagerPlanningSettingsStore;
  audit: AuditLog;
  cache: Cache;
}

export interface ManagerEditResult<T = ManagerMembershipOverride | ManagerLeaveOverride | ManagerPlanningSettings> {
  summary: string;
  record: T;
  undoToken: string;
}

type UndoRecord = { teamId: string; summary: string; used?: boolean } & (
  | { kind: 'MEMBERSHIP'; employeeId: string; before?: ManagerMembershipOverride; after: ManagerMembershipOverride }
  | { kind: 'LEAVE'; before?: ManagerLeaveOverride; after: ManagerLeaveOverride }
  | { kind: 'PLANNING'; before?: ManagerPlanningSettings; after: ManagerPlanningSettings }
);

export const MANAGER_UNDO_TTL_SECONDS = 86_400;

const sameRecord = (
  current: { id: string; revision: number } | undefined,
  expected: { id: string; revision: number } | undefined
) => current?.id === expected?.id && current?.revision === expected?.revision;

const range = (startDate: string, endDate: string) =>
  startDate === endDate ? formatShortDate(startDate) : `${formatShortDate(startDate)} to ${formatShortDate(endDate)}`;

const planningValues = (settings: ManagerPlanningSettingsInput): ManagerPlanningSettingsInput => ({
  planningStartDate: settings.planningStartDate,
  planningEndDate: settings.planningEndDate,
  hoursPerWorkday: settings.hoursPerWorkday,
  workdaysPerWeek: settings.workdaysPerWeek,
  targetWorkItemId: settings.targetWorkItemId,
  targetDate: settings.targetDate,
  currentSprintName: settings.currentSprintName,
  reason: settings.reason
});

function describePlanning(input: ManagerPlanningSettingsInput): string {
  const parts = [
    input.planningStartDate && input.planningEndDate
      ? `planning window ${range(input.planningStartDate, input.planningEndDate)}`
      : input.planningStartDate
        ? `planning start ${formatShortDate(input.planningStartDate)}`
        : input.planningEndDate
          ? `planning end ${formatShortDate(input.planningEndDate)}`
          : undefined,
    input.hoursPerWorkday !== undefined ? `${input.hoursPerWorkday} h per workday` : undefined,
    input.workdaysPerWeek !== undefined ? `${input.workdaysPerWeek} workdays per week` : undefined,
    input.targetWorkItemId && input.targetDate
      ? `${input.targetWorkItemId} target ${formatShortDate(input.targetDate)}`
      : undefined,
    input.currentSprintName ? `current sprint ${input.currentSprintName}` : undefined
  ].filter(Boolean);
  return parts.join('; ');
}

/**
 * Planner-only manager overrides (roster, leave not yet in Workday, planning inputs) with audit and a
 * 24-hour single-use undo. Jira and Workday are never written.
 */
export class ManagerEditService {
  constructor(
    private readonly datasets: PlanningDatasetProvider,
    private readonly ports: ManagerEditPorts
  ) {}

  /** Plan members plus everyone the connectors know, including people from other teams. */
  async directory(dataset?: PlanningDataset): Promise<Employee[]> {
    const current = dataset ?? (await this.datasets.getDataset());
    const available = this.datasets.listAvailableEmployees ? await this.datasets.listAvailableEmployees() : [];
    return [...new Map([...current.employees, ...available].map((employee) => [employee.id, employee])).values()];
  }

  async apply(actor: string, operation: ManagerEditOperation, channel = 'chat'): Promise<ManagerEditResult> {
    const dataset = await this.datasets.getDataset();
    const directory = await this.directory(dataset);
    const person = 'employeeId' in operation ? directory.find((entry) => entry.id === operation.employeeId) : undefined;
    const inPlan = 'employeeId' in operation && dataset.employees.some((entry) => entry.id === operation.employeeId);
    switch (operation.kind) {
      case 'INCLUDE_MEMBER':
        if (inPlan) throw new ManagerEditError('INVALID_INPUT', `${person?.name ?? operation.employeeId} is already in the planning team.`);
        return this.saveMembership(
          actor,
          { employeeId: operation.employeeId, action: 'INCLUDE', reason: operation.reason ?? 'Added to the planning team' },
          channel
        );
      case 'EXCLUDE_MEMBER':
        if (!inPlan) throw new ManagerEditError('INVALID_INPUT', `${person?.name ?? operation.employeeId} is not in the planning team.`);
        return this.saveMembership(
          actor,
          { employeeId: operation.employeeId, action: 'EXCLUDE', reason: operation.reason ?? 'Removed from the planning team' },
          channel
        );
      case 'REVERT_MEMBER': {
        const [override] = await this.ports.managerMembership.list(dataset.teamId, operation.employeeId);
        if (!override)
          throw new ManagerEditError('NOT_FOUND', `There is no manager roster change for ${person?.name ?? operation.employeeId} to revert.`);
        return this.revokeMembership(actor, override.id, channel);
      }
      case 'SAVE_LEAVE':
        return this.saveLeave(
          actor,
          {
            ...(operation.id ? { id: operation.id } : {}),
            employeeId: operation.employeeId,
            startDate: operation.startDate,
            endDate: operation.endDate ?? operation.startDate,
            ...(operation.hoursPerDay !== undefined ? { hoursPerDay: operation.hoursPerDay } : {}),
            reason: operation.reason ?? 'Reported to the manager; not yet in Workday'
          },
          channel
        );
      case 'REVOKE_LEAVE':
        return this.revokeLeave(actor, operation.id, channel);
      case 'SAVE_PLANNING': {
        const { kind: _kind, reason, ...values } = operation;
        return this.savePlanning(actor, { ...values, reason: reason ?? 'Updated by the manager in chat' }, channel);
      }
      case 'REVERT_PLANNING':
        return this.revokePlanning(actor, channel);
    }
  }

  async saveMembership(
    actor: string,
    raw: ManagerMembershipInput,
    channel = 'api'
  ): Promise<ManagerEditResult<ManagerMembershipOverride>> {
    const input = managerMembershipInputSchema.parse(raw);
    const dataset = await this.datasets.getDataset();
    const person = (await this.directory(dataset)).find((employee) => employee.id === input.employeeId);
    if (!person) throw new ManagerEditError('INVALID_INPUT', `Unknown connector member ${input.employeeId}.`);
    const [before] = await this.ports.managerMembership.list(dataset.teamId, input.employeeId);
    if (input.id && before?.id !== input.id)
      throw new ManagerEditError('NOT_FOUND', 'Manager membership override was not found.');
    const saved = await this.ports.managerMembership.save(dataset.teamId, actor, input);
    await this.audit(dataset.teamId, actor, saved.action === 'INCLUDE' ? 'manager_membership.included' : 'manager_membership.excluded', saved.employeeId, {
      overrideId: saved.id,
      revision: saved.revision,
      reason: saved.reason,
      channel
    });
    const fromTeam = person.teamId !== dataset.teamId ? ` (from ${person.teamId})` : '';
    const summary =
      saved.action === 'INCLUDE'
        ? `Added ${person.name}${fromTeam} to the ${dataset.teamName} planning team.`
        : `Removed ${person.name} from the ${dataset.teamName} planning team.`;
    return this.remember({ kind: 'MEMBERSHIP', teamId: dataset.teamId, employeeId: saved.employeeId, summary, before, after: saved });
  }

  async revokeMembership(actor: string, id: string, channel = 'api'): Promise<ManagerEditResult<ManagerMembershipOverride>> {
    const dataset = await this.datasets.getDataset();
    const before = (await this.ports.managerMembership.list(dataset.teamId)).find((override) => override.id === id);
    const revoked = before ? await this.ports.managerMembership.revoke(dataset.teamId, id, actor) : undefined;
    if (!before || !revoked) throw new ManagerEditError('NOT_FOUND', 'Manager membership override was not found.');
    await this.audit(dataset.teamId, actor, 'manager_membership.reverted', revoked.employeeId, {
      overrideId: id,
      revision: revoked.revision,
      channel
    });
    const name = (await this.directory(dataset)).find((employee) => employee.id === revoked.employeeId)?.name ?? revoked.employeeId;
    const summary = `Reverted the planning-team change for ${name}; the source roster applies again.`;
    return this.remember({ kind: 'MEMBERSHIP', teamId: dataset.teamId, employeeId: revoked.employeeId, summary, before, after: revoked });
  }

  async saveLeave(actor: string, raw: ManagerLeaveInput, channel = 'api'): Promise<ManagerEditResult<ManagerLeaveOverride>> {
    const input = managerLeaveInputSchema.parse(raw);
    const dataset = await this.datasets.getDataset();
    const person = dataset.employees.find((employee) => employee.id === input.employeeId);
    if (!person) throw new ManagerEditError('INVALID_INPUT', `Unknown team member ${input.employeeId}.`);
    const before = input.id
      ? (await this.ports.managerLeaves.list(dataset.teamId)).find((leave) => leave.id === input.id)
      : undefined;
    if (input.id && !before) throw new ManagerEditError('NOT_FOUND', 'Manager leave override was not found.');
    const saved = await this.ports.managerLeaves.save(dataset.teamId, actor, input);
    await this.audit(dataset.teamId, actor, before ? 'manager_leave.updated' : 'manager_leave.created', saved.employeeId, {
      overrideId: saved.id,
      revision: saved.revision,
      startDate: saved.startDate,
      endDate: saved.endDate,
      channel
    });
    const hours = saved.hoursPerDay !== undefined ? ` (${saved.hoursPerDay} h per day)` : '';
    const summary = `${before ? 'Updated' : 'Recorded'} leave for ${person.name}: ${range(saved.startDate, saved.endDate)}${hours}.`;
    return this.remember({ kind: 'LEAVE', teamId: dataset.teamId, summary, before, after: saved });
  }

  async revokeLeave(actor: string, id: string, channel = 'api'): Promise<ManagerEditResult<ManagerLeaveOverride>> {
    const dataset = await this.datasets.getDataset();
    const before = (await this.ports.managerLeaves.list(dataset.teamId)).find((leave) => leave.id === id);
    const revoked = before ? await this.ports.managerLeaves.revoke(dataset.teamId, id, actor) : undefined;
    if (!before || !revoked) throw new ManagerEditError('NOT_FOUND', 'Manager leave override was not found.');
    await this.audit(dataset.teamId, actor, 'manager_leave.revoked', revoked.employeeId, {
      overrideId: id,
      revision: revoked.revision,
      channel
    });
    const name = dataset.employees.find((employee) => employee.id === revoked.employeeId)?.name ?? revoked.employeeId;
    const summary = `Cancelled manager-reported leave for ${name}: ${range(revoked.startDate, revoked.endDate)}.`;
    return this.remember({ kind: 'LEAVE', teamId: dataset.teamId, summary, before, after: revoked });
  }

  async savePlanning(
    actor: string,
    raw: ManagerPlanningSettingsInput,
    channel = 'api'
  ): Promise<ManagerEditResult<ManagerPlanningSettings>> {
    const input = managerPlanningInputSchema.parse(raw);
    const dataset = await this.datasets.getDataset();
    if (input.targetWorkItemId && !dataset.workItems.some((item) => item.id === input.targetWorkItemId))
      throw new ManagerEditError('INVALID_INPUT', `Unknown target work item ${input.targetWorkItemId}.`);
    if (input.currentSprintName && !(dataset.sprints ?? []).some((sprint) => sprint.name === input.currentSprintName))
      throw new ManagerEditError('INVALID_INPUT', `Unknown sprint ${input.currentSprintName}.`);
    const before = await this.ports.managerPlanning.get(dataset.teamId);
    const startDate = input.planningStartDate ?? before?.planningStartDate ?? dataset.planningWindow?.startDate;
    const endDate = input.planningEndDate ?? before?.planningEndDate ?? dataset.planningWindow?.endDate;
    if (startDate && endDate && startDate > endDate)
      throw new ManagerEditError('INVALID_INPUT', 'The planning start date must not be after the end date.');
    const saved = await this.ports.managerPlanning.save(dataset.teamId, actor, input);
    await this.audit(dataset.teamId, actor, 'manager_planning.updated', dataset.teamId, {
      revision: saved.revision,
      reason: saved.reason,
      channel
    });
    const summary = `Updated planning inputs: ${describePlanning(input)}.`;
    return this.remember({ kind: 'PLANNING', teamId: dataset.teamId, summary, before, after: saved });
  }

  async revokePlanning(actor: string, channel = 'api'): Promise<ManagerEditResult<ManagerPlanningSettings>> {
    const dataset = await this.datasets.getDataset();
    const before = await this.ports.managerPlanning.get(dataset.teamId);
    const revoked = before ? await this.ports.managerPlanning.revoke(dataset.teamId, actor) : undefined;
    if (!before || !revoked) throw new ManagerEditError('NOT_FOUND', 'There are no manager planning inputs to revert.');
    await this.audit(dataset.teamId, actor, 'manager_planning.reverted', dataset.teamId, { revision: revoked.revision, channel });
    const summary = 'Reverted manager planning inputs; connector and configured values apply again.';
    return this.remember({ kind: 'PLANNING', teamId: dataset.teamId, summary, before, after: revoked });
  }

  /** Restores the state before an edit, unless the record has changed since then. */
  async undo(actor: string, token: string, channel = 'api'): Promise<{ summary: string }> {
    const dataset = await this.datasets.getDataset();
    const key = `manager-undo:${dataset.teamId}:${token}`;
    const record = await this.ports.cache.get<UndoRecord>(key);
    if (!record) throw new ManagerEditError('NOT_FOUND', 'This change can no longer be undone; undo is available for 24 hours.');
    if (record.used) throw new ManagerEditError('CONFLICT', 'This change was already undone.');
    const changed = () =>
      new ManagerEditError('CONFLICT', 'This record changed after the edit, so it was not undone. Review it in Team setup.');
    const { teamId } = record;
    if (record.kind === 'MEMBERSHIP') {
      const [current] = await this.ports.managerMembership.list(teamId, record.employeeId);
      if (!sameRecord(current, record.after.active ? record.after : undefined)) throw changed();
      if (record.before)
        await this.ports.managerMembership.save(teamId, actor, {
          id: record.before.id,
          employeeId: record.before.employeeId,
          action: record.before.action,
          reason: record.before.reason
        });
      else await this.ports.managerMembership.revoke(teamId, record.after.id, actor);
    } else if (record.kind === 'LEAVE') {
      const current = (await this.ports.managerLeaves.list(teamId)).find((leave) => leave.id === record.after.id);
      if (!sameRecord(current, record.after.active ? record.after : undefined)) throw changed();
      if (record.before)
        await this.ports.managerLeaves.save(teamId, actor, {
          id: record.before.id,
          employeeId: record.before.employeeId,
          startDate: record.before.startDate,
          endDate: record.before.endDate,
          hoursPerDay: record.before.hoursPerDay,
          reason: record.before.reason
        });
      else await this.ports.managerLeaves.revoke(teamId, record.after.id, actor);
    } else {
      const current = await this.ports.managerPlanning.get(teamId);
      if (!sameRecord(current, record.after.active ? record.after : undefined)) throw changed();
      if (record.before) await this.ports.managerPlanning.replace(teamId, actor, planningValues(record.before));
      else await this.ports.managerPlanning.revoke(teamId, actor);
    }
    await this.ports.cache.set(key, { ...record, used: true }, MANAGER_UNDO_TTL_SECONDS);
    await this.audit(teamId, actor, 'manager_edit.undone', record.kind === 'MEMBERSHIP' ? record.employeeId : record.after.id, {
      change: record.summary,
      channel
    });
    return { summary: `Undid: ${record.summary}` };
  }

  private async remember<T extends UndoRecord>(record: T): Promise<ManagerEditResult<T['after']>> {
    const undoToken = randomUUID();
    await this.ports.cache.set(`manager-undo:${record.teamId}:${undoToken}`, record, MANAGER_UNDO_TTL_SECONDS);
    return { summary: record.summary, record: record.after, undoToken };
  }

  private audit(teamId: string, actor: string, action: string, subject: string, details: Record<string, unknown>) {
    return this.ports.audit.append({ teamId, actor, action, subject, details });
  }
}
