import { useState } from 'react';
import {
  Badge,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Textarea,
  Title2
} from '@fluentui/react-components';
import {
  ArrowReset24Regular,
  Checkmark24Regular,
  Delete24Regular,
  Edit24Regular,
  PersonAdd24Regular,
  PersonSubtract24Regular,
  Save24Regular,
  Search24Regular
} from '@fluentui/react-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TEAM_ID } from '../api';
import { useApi, useTeamQuery } from '../hooks';

interface TeamMember {
  id: string;
  name: string;
  role: string;
  teamId: string;
  sourceTeamId: string;
  isCrossTeam: boolean;
  skills: { name: string; level: string }[];
  inPlanningTeam: boolean;
  managerOverride?: { id: string; action: 'INCLUDE' | 'EXCLUDE'; reason: string };
}

interface LeaveOverride {
  id: string;
  employeeId: string;
  startDate: string;
  endDate: string;
  hoursPerDay?: number;
  reason: string;
  revision: number;
  reconciled: boolean;
}

interface PlanningSettings {
  planningStartDate?: string;
  planningEndDate?: string;
  hoursPerWorkday?: number;
  workdaysPerWeek?: number;
  targetWorkItemId?: string;
  targetDate?: string;
  currentSprintName?: string;
  reason: string;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : 'The request failed.');

export function TeamManagementPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const members = useTeamQuery<TeamMember[]>('members');
  const leaves = useTeamQuery<LeaveOverride[]>('manager-overrides/leave');
  const settings = useTeamQuery<PlanningSettings | null>('manager-overrides/planning');
  const [leaveForm, setLeaveForm] = useState<Record<string, string>>({});
  const [planningForm, setPlanningForm] = useState<Record<string, string>>({});
  const [memberSearch, setMemberSearch] = useState('');
  const [memberFilter, setMemberFilter] = useState<'ALL' | 'INCLUDED' | 'OTHER_TEAM'>('ALL');
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [`/v1/teams/${TEAM_ID}/members`] }),
      queryClient.invalidateQueries({ queryKey: [`/v1/teams/${TEAM_ID}/manager-overrides/leave`] }),
      queryClient.invalidateQueries({ queryKey: [`/v1/teams/${TEAM_ID}/manager-overrides/planning`] }),
      queryClient.invalidateQueries({ queryKey: [`/v1/teams/${TEAM_ID}/assessment`] })
    ]);
  const membership = useMutation({
    mutationFn: (input: { id?: string; employeeId: string; action: 'INCLUDE' | 'EXCLUDE' }) =>
      api.post(
        `/v1/teams/${TEAM_ID}/manager-overrides/membership`,
        { ...input, reason: input.action === 'INCLUDE' ? 'Added to the planning team' : 'Removed from the planning team' },
        crypto.randomUUID()
      ),
    onSuccess: invalidate
  });
  const revertMembership = useMutation({
    mutationFn: (id: string) =>
      api.post(`/v1/teams/${TEAM_ID}/manager-overrides/membership/${id}/revoke`, {}, crypto.randomUUID()),
    onSuccess: invalidate
  });
  const saveLeave = useMutation({
    mutationFn: () =>
      api.post(
        `/v1/teams/${TEAM_ID}/manager-overrides/leave`,
        {
          ...(leaveForm.id ? { id: leaveForm.id } : {}),
          employeeId: leaveForm.employeeId,
          startDate: leaveForm.startDate,
          endDate: leaveForm.endDate,
          ...(leaveForm.hoursPerDay ? { hoursPerDay: Number(leaveForm.hoursPerDay) } : {}),
          reason: leaveForm.reason
        },
        crypto.randomUUID()
      ),
    onSuccess: () => {
      setLeaveForm({});
      void invalidate();
    }
  });
  const revokeLeave = useMutation({
    mutationFn: (id: string) =>
      api.post(`/v1/teams/${TEAM_ID}/manager-overrides/leave/${id}/revoke`, {}, crypto.randomUUID()),
    onSuccess: invalidate
  });
  const savePlanning = useMutation({
    mutationFn: () =>
      api.post(
        `/v1/teams/${TEAM_ID}/manager-overrides/planning`,
        {
          ...(planningForm.planningStartDate || settings.data?.planningStartDate
            ? { planningStartDate: planningForm.planningStartDate || settings.data?.planningStartDate }
            : {}),
          ...(planningForm.planningEndDate || settings.data?.planningEndDate
            ? { planningEndDate: planningForm.planningEndDate || settings.data?.planningEndDate }
            : {}),
          ...(planningForm.hoursPerWorkday || settings.data?.hoursPerWorkday
            ? { hoursPerWorkday: Number(planningForm.hoursPerWorkday || settings.data?.hoursPerWorkday) }
            : {}),
          ...(planningForm.workdaysPerWeek || settings.data?.workdaysPerWeek
            ? { workdaysPerWeek: Number(planningForm.workdaysPerWeek || settings.data?.workdaysPerWeek) }
            : {}),
          ...(planningForm.targetWorkItemId || settings.data?.targetWorkItemId
            ? { targetWorkItemId: planningForm.targetWorkItemId || settings.data?.targetWorkItemId }
            : {}),
          ...(planningForm.targetDate || settings.data?.targetDate
            ? { targetDate: planningForm.targetDate || settings.data?.targetDate }
            : {}),
          ...(planningForm.currentSprintName || settings.data?.currentSprintName
            ? { currentSprintName: planningForm.currentSprintName || settings.data?.currentSprintName }
            : {}),
          reason: planningForm.reason
        },
        crypto.randomUUID()
      ),
    onSuccess: () => {
      setPlanningForm({});
      void invalidate();
    }
  });
  const revertPlanning = useMutation({
    mutationFn: () => api.post(`/v1/teams/${TEAM_ID}/manager-overrides/planning/revoke`, {}, crypto.randomUUID()),
    onSuccess: invalidate
  });
  const memberById = new Map((members.data ?? []).map((member) => [member.id, member]));
  const numberInRange = (value: string | undefined, min: number, max: number, integer = false) => {
    if (!value) return true;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max && (!integer || Number.isInteger(parsed));
  };
  const leaveRangeInvalid = Boolean(
    leaveForm.startDate && leaveForm.endDate && leaveForm.startDate > leaveForm.endDate
  );
  const leaveHoursInvalid = !numberInRange(leaveForm.hoursPerDay, 0.1, 24);
  const effectivePlanningStart = planningForm.planningStartDate ?? settings.data?.planningStartDate;
  const effectivePlanningEnd = planningForm.planningEndDate ?? settings.data?.planningEndDate;
  const planningRangeInvalid = Boolean(
    effectivePlanningStart && effectivePlanningEnd && effectivePlanningStart > effectivePlanningEnd
  );
  const planningHoursInvalid = !numberInRange(
    planningForm.hoursPerWorkday ?? settings.data?.hoursPerWorkday?.toString(),
    0.1,
    24
  );
  const planningDaysInvalid = !numberInRange(
    planningForm.workdaysPerWeek ?? settings.data?.workdaysPerWeek?.toString(),
    1,
    7,
    true
  );
  const effectiveTargetItem = planningForm.targetWorkItemId ?? settings.data?.targetWorkItemId;
  const effectiveTargetDate = planningForm.targetDate ?? settings.data?.targetDate;
  const targetPairInvalid = Boolean(effectiveTargetItem) !== Boolean(effectiveTargetDate);
  const visibleMembers = (members.data ?? []).filter((member) => {
    const query = memberSearch.trim().toLowerCase();
    const matchesSearch =
      !query ||
      member.name.toLowerCase().includes(query) ||
      member.role.toLowerCase().includes(query) ||
      member.sourceTeamId.toLowerCase().includes(query) ||
      member.skills.some((skill) => skill.name.toLowerCase().includes(query));
    const matchesFilter =
      memberFilter === 'ALL' ||
      (memberFilter === 'INCLUDED' && member.inPlanningTeam) ||
      (memberFilter === 'OTHER_TEAM' && member.isCrossTeam);
    return matchesSearch && matchesFilter;
  });
  const setField = (setter: typeof setLeaveForm) => (_event: unknown, data: { value: string }, name: string) =>
    setter((current) => ({ ...current, [name]: data.value }));

  if (members.isLoading || leaves.isLoading || settings.isLoading) return <Spinner label="Loading team controls" />;
  const errors = [members.error, leaves.error, settings.error, membership.error, saveLeave.error, savePlanning.error];
  const error = errors.find(Boolean);

  return (
    <section className="management-page" aria-labelledby="management-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Manager controls</span>
          <Title2 as="h1" id="management-title">Team planning inputs</Title2>
          <p>Edit planner-only assumptions without changing Workday, Jira, or the source roster.</p>
        </div>
        <Badge appearance="outline">Audited</Badge>
      </div>
      {error && <MessageBar intent="error"><MessageBarBody>{errorMessage(error)}</MessageBarBody></MessageBar>}

      <section className="management-section" aria-labelledby="members-title">
        <div className="management-section__heading">
          <div><span className="page-eyebrow">Directory</span><h2 id="members-title">Planning team</h2></div>
          <Badge appearance="outline">Source membership is unchanged</Badge>
        </div>
        <div className="roster-toolbar">
          <Field label="Find a person, skill, role, or team">
            <Input contentBefore={<Search24Regular />} value={memberSearch} onChange={(_event, data) => setMemberSearch(data.value)} placeholder="Search directory" />
          </Field>
          <div className="segmented-control" aria-label="Filter directory members">
            <Button appearance={memberFilter === 'ALL' ? 'primary' : 'secondary'} onClick={() => setMemberFilter('ALL')}>All</Button>
            <Button appearance={memberFilter === 'INCLUDED' ? 'primary' : 'secondary'} onClick={() => setMemberFilter('INCLUDED')}>Planning team</Button>
            <Button appearance={memberFilter === 'OTHER_TEAM' ? 'primary' : 'secondary'} onClick={() => setMemberFilter('OTHER_TEAM')}>Other teams</Button>
          </div>
          <span className="roster-count">{visibleMembers.length} shown</span>
        </div>
        <div className="panel table-scroll">
          <Table aria-label="Planning team members">
            <TableHeader><TableRow><TableHeaderCell>Member</TableHeaderCell><TableHeaderCell>Source team</TableHeaderCell><TableHeaderCell>Role</TableHeaderCell><TableHeaderCell>Skills</TableHeaderCell><TableHeaderCell>Plan status</TableHeaderCell><TableHeaderCell>Action</TableHeaderCell></TableRow></TableHeader>
            <TableBody>
              {visibleMembers.map((member) => (
                <TableRow key={member.id} className={member.isCrossTeam ? 'roster-row--cross-team' : undefined}>
                  <TableCell>
                    <div className="roster-member">
                      <strong>{member.name}</strong>
                      <small>Planning team member</small>
                    </div>
                  </TableCell>
                  <TableCell><Badge appearance="tint" color={member.isCrossTeam ? 'warning' : 'brand'}>{member.sourceTeamId}</Badge></TableCell>
                  <TableCell>{member.role}</TableCell>
                  <TableCell>{member.skills.map((skill) => skill.name).join(', ')}</TableCell>
                  <TableCell><Badge appearance="tint" color={member.inPlanningTeam ? 'success' : 'informative'}>{member.inPlanningTeam ? 'In plan' : 'Available'}</Badge></TableCell>
                  <TableCell>
                    <div className="inline-actions">
                      <Button size="small" appearance={member.inPlanningTeam ? 'secondary' : 'primary'} icon={member.inPlanningTeam ? <PersonSubtract24Regular /> : <PersonAdd24Regular />} disabled={membership.isPending} title={member.inPlanningTeam ? 'Remove this person only from this planning team' : 'Add this person only to this planning team'} onClick={() => membership.mutate({ employeeId: member.id, action: member.inPlanningTeam ? 'EXCLUDE' : 'INCLUDE' })}>
                        {member.inPlanningTeam ? 'Remove from plan' : 'Add to plan'}
                      </Button>
                      {member.managerOverride && <Button size="small" appearance="subtle" icon={<ArrowReset24Regular />} title="Remove the manager override and restore Workday membership" onClick={() => { const overrideId = member.managerOverride?.id; if (overrideId) revertMembership.mutate(overrideId); }}>Revert to source</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!visibleMembers.length && <div className="roster-empty">No directory members match the current search and filter.</div>}
        </div>
      </section>

      <div className="management-grid">
        <section className="panel management-form-panel" aria-labelledby="leave-title">
          <span className="page-eyebrow">Leave not yet in Workday</span>
          <h2 id="leave-title">Manager-reported leave</h2>
          <form onSubmit={(event) => { event.preventDefault(); saveLeave.mutate(); }}>
            <div className="field-grid">
              <Field label="Team member" required><select aria-label="Team member" required value={leaveForm.employeeId ?? ''} onChange={(event) => setLeaveForm((current) => ({ ...current, employeeId: event.target.value }))}><option value="">Select member</option>{(members.data ?? []).filter((member) => member.inPlanningTeam).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>
              <Field label="Hours per day" validationState={leaveHoursInvalid ? 'error' : 'none'} validationMessage={leaveHoursInvalid ? 'Enter 0.1 to 24 hours.' : undefined}><Input type="number" min={0.1} max={24} step={0.1} value={leaveForm.hoursPerDay ?? ''} onChange={(event, data) => setField(setLeaveForm)(event, data, 'hoursPerDay')} /></Field>
              <Field label="Start date" required><Input required type="date" max={leaveForm.endDate || undefined} value={leaveForm.startDate ?? ''} onChange={(event, data) => setField(setLeaveForm)(event, data, 'startDate')} /></Field>
              <Field label="End date" required validationState={leaveRangeInvalid ? 'error' : 'none'} validationMessage={leaveRangeInvalid ? 'End date cannot be before start date.' : undefined}><Input required type="date" min={leaveForm.startDate || undefined} value={leaveForm.endDate ?? ''} onChange={(event, data) => setField(setLeaveForm)(event, data, 'endDate')} /></Field>
            </div>
            <Field label="Reason" required><Textarea required value={leaveForm.reason ?? ''} onChange={(event, data) => setField(setLeaveForm)(event, data, 'reason')} /></Field>
            <div className="form-actions"><Button appearance="primary" type="submit" icon={<Save24Regular />} disabled={saveLeave.isPending || leaveRangeInvalid || leaveHoursInvalid}>{leaveForm.id ? 'Update leave' : 'Add leave'}</Button>{leaveForm.id && <Button appearance="secondary" onClick={() => setLeaveForm({})}>Cancel edit</Button>}</div>
          </form>
          <div className="override-list">
            {(leaves.data ?? []).map((leave) => (
              <div className="override-row" key={leave.id}>
                <div><strong>{memberById.get(leave.employeeId)?.name ?? leave.employeeId}</strong><span>{leave.startDate} to {leave.endDate}</span><small>{leave.reason}{leave.reconciled ? ' · Reconciled with source' : ''}</small></div>
                <div className="inline-actions"><Button size="small" appearance="subtle" icon={<Edit24Regular />} onClick={() => setLeaveForm({ id: leave.id, employeeId: leave.employeeId, startDate: leave.startDate, endDate: leave.endDate, hoursPerDay: leave.hoursPerDay?.toString() ?? '', reason: leave.reason })}>Edit</Button><Button size="small" appearance="subtle" icon={<Delete24Regular />} onClick={() => revokeLeave.mutate(leave.id)}>Remove</Button></div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel management-form-panel" aria-labelledby="planning-inputs-title">
          <span className="page-eyebrow">Required assumptions</span>
          <h2 id="planning-inputs-title">Development dates and target</h2>
          <form onSubmit={(event) => { event.preventDefault(); savePlanning.mutate(); }}>
            <div className="field-grid">
              <Field label="Start date" required><Input required type="date" max={planningForm.planningEndDate || settings.data?.planningEndDate || undefined} value={planningForm.planningStartDate ?? settings.data?.planningStartDate ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'planningStartDate')} /></Field>
              <Field label="End date" required validationState={planningRangeInvalid ? 'error' : 'none'} validationMessage={planningRangeInvalid ? 'End date cannot be before start date.' : undefined}><Input required type="date" min={planningForm.planningStartDate || settings.data?.planningStartDate || undefined} value={planningForm.planningEndDate ?? settings.data?.planningEndDate ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'planningEndDate')} /></Field>
              <Field label="Hours per workday" validationState={planningHoursInvalid ? 'error' : 'none'} validationMessage={planningHoursInvalid ? 'Enter 0.1 to 24 hours.' : undefined}><Input type="number" min={0.1} max={24} step={0.1} value={planningForm.hoursPerWorkday ?? settings.data?.hoursPerWorkday?.toString() ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'hoursPerWorkday')} /></Field>
              <Field label="Workdays per week" validationState={planningDaysInvalid ? 'error' : 'none'} validationMessage={planningDaysInvalid ? 'Enter a whole number from 1 to 7.' : undefined}><Input type="number" min={1} max={7} step={1} value={planningForm.workdaysPerWeek ?? settings.data?.workdaysPerWeek?.toString() ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'workdaysPerWeek')} /></Field>
              <Field label="Target work item" validationState={targetPairInvalid ? 'error' : 'none'} validationMessage={targetPairInvalid ? 'Provide the work item and target date together.' : undefined}><Input value={planningForm.targetWorkItemId ?? settings.data?.targetWorkItemId ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'targetWorkItemId')} placeholder="PDS-117632" /></Field>
              <Field label="Target date" validationState={targetPairInvalid ? 'error' : 'none'} validationMessage={targetPairInvalid ? 'Provide the work item and target date together.' : undefined}><Input type="date" value={planningForm.targetDate ?? settings.data?.targetDate ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'targetDate')} /></Field>
              <Field label="Current sprint"><Input value={planningForm.currentSprintName ?? settings.data?.currentSprintName ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'currentSprintName')} placeholder="Sprint 42" /></Field>
            </div>
            <Field label="Reason" required><Textarea required value={planningForm.reason ?? ''} onChange={(event, data) => setField(setPlanningForm)(event, data, 'reason')} /></Field>
            <div className="form-actions"><Button appearance="primary" type="submit" icon={<Checkmark24Regular />} disabled={savePlanning.isPending || planningRangeInvalid || planningHoursInvalid || planningDaysInvalid || targetPairInvalid}>Save inputs</Button>{settings.data && <Button appearance="secondary" icon={<ArrowReset24Regular />} onClick={() => revertPlanning.mutate()}>Revert to source</Button>}</div>
          </form>
        </section>
      </div>
    </section>
  );
}
