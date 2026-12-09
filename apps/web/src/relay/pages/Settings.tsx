import { useState } from 'react';
import { usesEntra } from '../../api';
import { ValueDialog } from '../dialogs';
import { useResetDemo } from '../hooks';
import { useRelay } from '../RelayApp';
import type { Weekday } from '../types';
import {
  Btn,
  Dialog,
  Field,
  FieldGroup,
  Heading,
  Icon,
  Info,
  Panel,
  Pill,
  WeekdayPicker,
  errorMessage,
  fmt,
  useToast,
  weekdayText
} from '../ui';

function WorkingTimeDialog({ onClose }: { onClose: () => void }) {
  const { view, run } = useRelay();
  const [location, setLocation] = useState(view.teamCalendar.location);
  const [hours, setHours] = useState(String(view.teamCalendar.hoursPerDay));
  const [weekdays, setWeekdays] = useState<Weekday[]>(view.teamCalendar.workingWeekdays);
  const hoursValue = Number(hours);
  const validHours =
    Number.isFinite(hoursValue) && hoursValue >= 1 && hoursValue <= 12 && Number.isInteger(hoursValue * 2);
  const productive = validHours ? Math.round(hoursValue * (1 - view.workspace.reserve / 100) * 2) / 2 : 0;
  const save = async () => {
    if (await run({ kind: 'set-team-calendar', location, hoursPerDay: hoursValue, workingWeekdays: weekdays }))
      onClose();
  };
  return (
    <Dialog
      title="Team working time"
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn
            kind="primary"
            icon="check"
            disabled={!view.canManage || !validHours || !weekdays.length}
            onClick={() => void save()}
          >
            Save working time
          </Btn>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Holiday calendar">
          <select value={location} onChange={(event) => setLocation(event.target.value)}>
            {view.calendar.locations.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Hours per working day">
          <input
            type="number"
            min={1}
            max={12}
            step={0.5}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
          />
        </Field>
        <FieldGroup label="Working week" full>
          <WeekdayPicker value={weekdays} onChange={setWeekdays} />
        </FieldGroup>
      </div>
      {!validHours && <div className="callout callout-error">Enter 1 to 12 hours, in half hours.</div>}
      {!weekdays.length && <div className="callout callout-error">Choose at least one working day.</div>}
      <p className="demo-note">
        Productive day: {hours || '—'}h − {view.workspace.reserve}% reserve = <strong>{productive}h</strong>. People on
        the team’s standard day move to the new hours; part-time hours stay as set.
      </p>
    </Dialog>
  );
}

export function SettingsPage() {
  const { view } = useRelay();
  const resetDemo = useResetDemo();
  const toast = useToast();
  const [editing, setEditing] = useState<'reserve' | 'time' | 'reset'>();
  const ws = view.workspace;
  const confirmReset = async () => {
    try {
      const result = await resetDemo.mutateAsync();
      toast(result.label);
      setEditing(undefined);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };
  const team = view.teamCalendar;
  const locationName = view.calendar.locations.find((entry) => entry.id === team.location)?.name ?? team.location;
  const ai = view.providers.breakdown.startsWith('ai:');
  const integrations: [string, string, string, string][] = [
    ['Aha! requirements', 'Requirements imported read-only', 'Mock source', 'green'],
    [
      'Jira work items',
      view.providers.jira === 'mock'
        ? 'Publishing writes to the in-app mock Jira'
        : 'Publishing writes to Jira after approval',
      view.providers.jira === 'mock' ? 'Mock source' : 'Connected',
      'green'
    ],
    [
      'AI story breakdown',
      ai
        ? `Azure AI Foundry model (${view.providers.breakdown.slice(3)}) with validation and template fallback`
        : 'Deterministic template — set the AI endpoint to enable the model',
      ai ? 'Connected' : 'Fallback',
      ai ? 'green' : 'amber'
    ],
    ['HR availability', 'Leave is entered in the planner; HR records are never changed', 'Manual', 'gray']
  ];
  return (
    <>
      <Heading
        eyebrow="Workspace configuration"
        title="Settings & integrations"
        sub={`Team ${ws.teamName} · ${ws.module}`}
      />
      <div className="settings-grid">
        <Panel title="Integration status" sub="Connections used by this workspace">
          <div className="panel-body">
            {integrations.map(([name, note, status, tone]) => (
              <div className="setting-row" key={name}>
                <div>
                  <strong>{name}</strong>
                  <p className="section-note">{note}</p>
                </div>
                <Pill tone={tone}>{status}</Pill>
              </div>
            ))}
          </div>
        </Panel>
        <Panel
          title="Planning defaults"
          sub="Calendar and capacity settings used by every planning calculation"
          action={
            view.canManage ? (
              <Btn kind="ghost" icon="edit" onClick={() => setEditing('time')}>
                Edit working time
              </Btn>
            ) : undefined
          }
        >
          <div className="panel-body">
            <div className="setting-row">
              <span>
                Productive day
                <Info text="Hours per working day minus the support reserve, to the nearest half hour. Each person's own hours and working days override the team default." />
              </span>
              <strong>
                {team.hoursPerDay}h − {ws.reserve}% = {team.productiveHours}h
              </strong>
            </div>
            <div className="setting-row">
              <span>Support reserve</span>
              <strong>{ws.reserve}%</strong>
              {view.canManage && (
                <Btn icon="edit" onClick={() => setEditing('reserve')}>
                  Edit
                </Btn>
              )}
            </div>
            <div className="setting-row">
              <span>Working week</span>
              <strong>{weekdayText(team.workingWeekdays)}</strong>
            </div>
            <div className="setting-row">
              <span>Holiday calendar</span>
              <strong>{locationName}</strong>
            </div>
            <div className="setting-row">
              <span>
                Holidays
                <Info text="Public holidays of the team's location. People can use another location's calendar from their planning profile." />
              </span>
              <strong>{view.calendar.holidays.map((day) => fmt(day)).join(', ') || 'None'}</strong>
            </div>
            <div className="setting-row">
              <span>
                Planning date
                <Info text="Capacity before this date counts as zero. It moves forward with the calendar automatically." />
              </span>
              <strong>{fmt(ws.asOf)}</strong>
            </div>
            <div className="setting-row">
              <span>Sprints</span>
              <strong>{view.calendar.sprints.map((sprint) => sprint.name).join(', ')}</strong>
            </div>
            <div className="setting-row">
              <span>Plan state</span>
              <Pill>{ws.stage}</Pill>
            </div>
            <div className="setting-row">
              <span>Your access</span>
              <Pill tone={view.canManage ? 'green' : 'gray'}>
                {view.canManage ? 'Manager · can change the plan' : 'Read-only'}
              </Pill>
            </div>
            {!usesEntra && view.canResetDemo && (
              <div className="setting-row">
                <div>
                  <strong>Sandbox demo data</strong>
                  <p className="section-note">Restore all teams, leave, drafts and loans to the clean demo baseline.</p>
                </div>
                <Btn kind="danger" icon="refresh" onClick={() => setEditing('reset')}>
                  Reset demo data
                </Btn>
              </div>
            )}
          </div>
        </Panel>
      </div>
      <Panel title="Activity history" sub="Audit of plan changes in this workspace">
        <div className="panel-body">
          {ws.history.length ? (
            [...ws.history].reverse().map((entry) => (
              <div className="audit-row" key={`${entry.time}-${entry.label}`}>
                <span className="kpi-icon">
                  <Icon name="history" size={15} />
                </span>
                <span>
                  {entry.label}
                  {entry.actor ? <small className="muted"> · {entry.actor}</small> : null}
                </span>
                <time>{new Date(entry.time).toLocaleString()}</time>
              </div>
            ))
          ) : (
            <p className="muted small">No changes recorded yet. Your next change will appear here.</p>
          )}
        </div>
      </Panel>
      {editing === 'reserve' && (
        <ValueDialog
          title="Edit support reserve"
          label="Reserve (%)"
          kind="set-reserve"
          numeric
          initial={String(ws.reserve)}
          onClose={() => setEditing(undefined)}
        />
      )}
      {editing === 'time' && <WorkingTimeDialog onClose={() => setEditing(undefined)} />}
      {editing === 'reset' && (
        <Dialog
          title="Reset demo data?"
          onClose={() => setEditing(undefined)}
          footer={
            <>
              <Btn onClick={() => setEditing(undefined)}>Cancel</Btn>
              <Btn kind="danger" icon="refresh" disabled={resetDemo.isPending} onClick={() => void confirmReset()}>
                {resetDemo.isPending ? 'Resetting…' : 'Confirm reset'}
              </Btn>
            </>
          }
        >
          <p className="small muted">
            This restores all five teams to the initial sandbox baseline: generated drafts, applied leave, approvals,
            published mock Jira items, and active capacity-exchange loans will be cleared.
          </p>
        </Dialog>
      )}
    </>
  );
}
