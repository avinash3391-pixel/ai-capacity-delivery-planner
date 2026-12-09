import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAllocationPreview, useScenarioPreview } from './hooks';
import { useRelay } from './RelayApp';
import { STATUSES } from './components';
import type { AllocationPreview, ScenarioPreview, Story, Weekday } from './types';
import {
  Avatar,
  Bar,
  Btn,
  Dialog,
  errorMessage,
  Field,
  FieldGroup,
  Icon,
  Info,
  Pill,
  WeekdayPicker,
  fmt,
  pct,
  useToast,
  weekdayText
} from './ui';

const SKILLS = ['Mobile', 'React', 'API', 'Java', 'SQL', 'QA', 'Backend', 'Frontend', 'Node.js'];
const isDraft = (story: Story) => !story.imported && !story.published;
const dayNum = (iso?: string | null) => (iso ? Math.floor(Date.parse(`${iso}T12:00:00Z`) / 86_400_000) : null);

function defaultLeaveEnd(asOf: string, weekdays: Weekday[], holidays: string[], count = 5): string {
  const day = new Date(`${asOf}T12:00:00Z`);
  let found = 0;
  for (let i = 0; i < 30; i += 1) {
    const iso = day.toISOString().slice(0, 10);
    const weekday = (((day.getUTCDay() + 6) % 7) + 1) as Weekday;
    if (weekdays.includes(weekday) && !holidays.includes(iso)) {
      found += 1;
      if (found >= count) return iso;
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return asOf;
}

function ScenarioVisual({
  person,
  start,
  end,
  asOf,
  result,
  requirements
}: {
  person?: { name: string; color: string; role: string };
  start: string;
  end: string;
  asOf: string;
  result: ScenarioPreview;
  requirements: { id: string; title: string; target?: string | null }[];
}) {
  const defaultId = useMemo(() => {
    const atRisk = result.impact.find((row) => row.withLeave.status === 'At risk');
    const slipped = result.impact.find(
      (row) => row.withLeave.end && row.current.end && row.withLeave.end > row.current.end
    );
    return (atRisk ?? slipped ?? result.impact[0])?.id ?? '';
  }, [result.impact]);
  const [focusId, setFocusId] = useState(defaultId);
  useEffect(() => {
    setFocusId(defaultId);
  }, [defaultId]);

  const focused = result.impact.find((row) => row.id === focusId) ?? result.impact[0];
  const req = focused ? requirements.find((entry) => entry.id === focused.id) : undefined;

  const healthOf = (pick: (row: ScenarioPreview['impact'][number]) => ScenarioPreview['impact'][number]['current']) =>
    result.impact.some((row) => pick(row).status === 'At risk') ? 'At risk' : 'Feasible';
  const originalHealth = healthOf((row) => row.current);
  const leaveHealth = healthOf((row) => row.withLeave);
  const recoveryHealth = healthOf((row) => row.recovery);

  const origin = dayNum(asOf) ?? 0;
  const targetDay = dayNum(req?.target);
  const dates = [focused?.current.end, focused?.withLeave.end, focused?.recovery.end, req?.target]
    .map(dayNum)
    .filter((value): value is number => value !== null);
  const maxDay = Math.max(origin + 5, ...(dates.length ? dates : [origin + 10])) + 2;
  const span = Math.max(1, maxDay - origin);
  const pos = (iso?: string | null) => {
    const d = dayNum(iso);
    if (d === null) return 0;
    return Math.max(12, Math.min(98, ((d - origin) / span) * 100));
  };
  const deadlinePct = targetDay !== null ? Math.max(10, Math.min(95, ((targetDay - origin) / span) * 100)) : null;

  const rows = focused
    ? [
        { key: 'current', label: 'Original plan', forecast: focused.current },
        { key: 'leave', label: 'With leave', forecast: focused.withLeave },
        { key: 'recovery', label: 'Recovery', forecast: focused.recovery }
      ]
    : [];

  return (
    <div className="scenario-visual">
      <div className="scenario-summary-card">
        <div className="scenario-person">
          <Avatar member={person} />
          <div>
            <strong>{person?.name ?? 'Team member'}</strong>
            <small>
              {fmt(start)} – {fmt(end)} ·{' '}
              {result.lostBySprint.map((entry) => `Sprint ${entry.sprintId}: ${entry.hours}h`).join(', ') ||
                'no working days in the plan'}
            </small>
          </div>
        </div>
        <div className="scenario-loss" aria-label={`${result.lostHours}h less capacity`}>
          −{result.lostHours}h
        </div>
      </div>

      <div className="scenario-health-strip" aria-label="Delivery health comparison">
        <div>
          <small>Original</small>
          <span className={`health ${originalHealth === 'At risk' ? 'risk' : 'ok'}`}>{originalHealth}</span>
        </div>
        <div>
          <small>Leave impact</small>
          <span className={`health ${leaveHealth === 'At risk' ? 'risk' : 'ok'}`}>{leaveHealth}</span>
        </div>
        <div>
          <small>Recovery</small>
          <span className={`health ${recoveryHealth === 'At risk' ? 'risk' : 'ok'}`}>{recoveryHealth}</span>
        </div>
      </div>

      {focused && (
        <div className="scenario-timeline-card">
          <div className="scenario-timeline-head">
            <div>
              <strong>
                {focused.id} · {req?.title ?? focused.id}
              </strong>
              {req?.target && <small>Target deadline {fmt(req.target)}</small>}
            </div>
            {result.impact.length > 1 && (
              <select
                aria-label="Focused requirement"
                value={focused.id}
                onChange={(event) => setFocusId(event.target.value)}
              >
                {result.impact.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.id} · {requirements.find((entry) => entry.id === row.id)?.title ?? row.id}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="scenario-timeline-grid">
            {deadlinePct !== null && (
              <div className="scenario-deadline-caption">
                <span style={{ left: `${deadlinePct}%` }}>{fmt(req?.target)} deadline</span>
              </div>
            )}
            {rows.map((row) => {
              const width = pos(row.forecast.end);
              const tone =
                row.forecast.status === 'At risk'
                  ? 'risk'
                  : row.key === 'leave' &&
                      focused.current.end &&
                      row.forecast.end &&
                      row.forecast.end > focused.current.end
                    ? 'warn'
                    : 'ok';
              return (
                <div className="scenario-timeline-row" key={row.key}>
                  <span className="scenario-row-label">{row.label}</span>
                  <div className="scenario-track">
                    {width > 0 ? (
                      <div className={`scenario-bar ${tone}`} style={{ width: `${width}%` }}>
                        <span>{fmt(row.forecast.end)}</span>
                      </div>
                    ) : (
                      <span className="small muted">Not scheduled</span>
                    )}
                    {deadlinePct !== null && (
                      <span className="scenario-deadline-line" style={{ left: `${deadlinePct}%` }} aria-hidden="true" />
                    )}
                  </div>
                  <div className="scenario-row-status">
                    <Pill>{row.forecast.status}</Pill>
                  </div>
                </div>
              );
            })}
            <div className="scenario-timeline-axis">
              <span>Snapshot {fmt(asOf)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** What-if: simulate leave on the current plan (any time), see impact on every requirement and a recovery proposal. */
export function ScenarioDialog({
  onClose,
  initial
}: {
  onClose: () => void;
  initial?: { memberId: string; start: string; end: string };
}) {
  const { view, teamId, run, member } = useRelay();
  const navigate = useNavigate();
  const preview = useScenarioPreview(teamId);
  const people = view.workspace.members.filter((entry) => !entry.loanOnly);
  const [memberId, setMemberId] = useState(
    initial?.memberId ?? people.find((entry) => entry.id === 'priya')?.id ?? people[0]?.id ?? ''
  );
  const [start, setStart] = useState(initial?.start ?? view.workspace.asOf);
  const [end, setEnd] = useState(
    initial?.end ?? defaultLeaveEnd(view.workspace.asOf, view.teamCalendar.workingWeekdays, view.calendar.holidays, 5)
  );
  const [includeManual, setIncludeManual] = useState(false);
  const [result, setResult] = useState<ScenarioPreview>();
  const [error, setError] = useState<string>();
  const calculate = async () => {
    setError(undefined);
    try {
      setResult(await preview.mutateAsync({ memberId, start, end, includeManual }));
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  useEffect(() => {
    if (initial) void calculate();
    // Initial what-if from the assistant is calculated once on open.
  }, []);
  const apply = async (mode: 'leave' | 'recovery') => {
    if (await run({ kind: 'apply-scenario', memberId, start, end, mode, includeManual })) {
      onClose();
      navigate('/planning/forecast');
    }
  };
  const req = (id: string) => view.workspace.requirements.find((entry) => entry.id === id);
  return (
    <Dialog
      wide
      title={result ? 'What-if impact and recovery proposal' : 'Simulate a capacity change'}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          {result ? (
            <>
              <Btn onClick={() => setResult(undefined)}>Change inputs</Btn>
              <Btn onClick={() => void apply('leave')} disabled={!view.canManage}>
                Apply leave only
              </Btn>
              <Btn
                kind="primary"
                icon="check"
                onClick={() => void apply('recovery')}
                disabled={!view.canManage || result.changes.length === 0}
              >
                Apply recovery plan
              </Btn>
            </>
          ) : (
            <Btn kind="primary" icon="ai" onClick={() => void calculate()} disabled={preview.isPending}>
              {preview.isPending ? 'Calculating…' : 'Calculate impact'}
            </Btn>
          )}
        </>
      }
    >
      {!result ? (
        <>
          <p className="muted small">
            Preview only: the plan is unchanged until you apply a proposal. Works on committed Jira work even before new
            stories are planned.
          </p>
          <div className="form-grid">
            <Field label="Engineer" full>
              <select value={memberId} onChange={(event) => setMemberId(event.target.value)}>
                {people.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} · {entry.skills.join(', ')}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Leave starts">
              <input type="date" value={start} onChange={(event) => setStart(event.target.value)} />
            </Field>
            <Field label="Leave ends">
              <input type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
            </Field>
            <label className="full check-row">
              <input
                type="checkbox"
                checked={includeManual}
                onChange={(event) => setIncludeManual(event.target.checked)}
              />
              Also re-allocate stories I assigned by hand
            </label>
          </div>
          {error && <div className="callout callout-error">{error}</div>}
        </>
      ) : (
        <>
          <ScenarioVisual
            person={member(memberId)}
            start={start}
            end={end}
            asOf={view.workspace.asOf}
            result={result}
            requirements={view.workspace.requirements}
          />
          <p className="muted small">
            {member(memberId)?.name} · {fmt(start)} – {fmt(end)} · {result.lostHours}h less capacity (
            {result.lostBySprint.map((entry) => `Sprint ${entry.sprintId}: ${entry.hours}h`).join(', ') ||
              'no working days in the plan'}
            ).
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Requirement</th>
                  <th>Current plan</th>
                  <th>With leave</th>
                  <th>Recovery proposal</th>
                </tr>
              </thead>
              <tbody>
                {result.impact.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <small>{row.id}</small>
                      <strong>{req(row.id)?.title}</strong>
                    </td>
                    {[row.current, row.withLeave, row.recovery].map((forecast, index) => (
                      <td key={index}>
                        <strong>{fmt(forecast.end)}</strong> <Pill>{forecast.status}</Pill>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Proposed allocation changes</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Story</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {result.changes.length ? (
                  result.changes.map((change) => (
                    <tr key={change.storyId}>
                      <td className="story-title">
                        {change.storyId} · {view.workspace.stories.find((story) => story.id === change.storyId)?.title}
                      </td>
                      <td>
                        {member(change.before.assigneeId)?.name.split(' ')[0] ?? '—'} · S{change.before.sprintId ?? '—'}
                      </td>
                      <td>
                        {member(change.after.assigneeId)?.name.split(' ')[0] ?? '—'} · S{change.after.sprintId ?? '—'}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={3}>No allocation change improves the schedule.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className={`callout ${result.restores ? '' : 'callout-error'}`}>
            {result.restores
              ? 'The recovery keeps every requirement at least as good as the current plan.'
              : 'The recovery cannot protect every requirement. Consider moving scope, a later target, or a request on the Capacity exchange.'}{' '}
            {result.notes.join(' ')} Nothing has been applied yet.
          </div>
        </>
      )}
    </Dialog>
  );
}

/** AI allocation preview. The manager can change any engineer or start sprint; the schedule is recalculated each time. */
export function AllocationDialog({ onClose }: { onClose: () => void }) {
  const { view, teamId, run, member } = useRelay();
  const navigate = useNavigate();
  const toast = useToast();
  const preview = useAllocationPreview(teamId);
  const [overrides, setOverrides] = useState<Record<string, { assigneeId?: string | null; sprintId?: number | null }>>(
    {}
  );
  const [data, setData] = useState<AllocationPreview>();
  useEffect(() => {
    preview
      .mutateAsync(Object.entries(overrides).map(([storyId, change]) => ({ storyId, ...change })))
      .then(setData)
      .catch((error: unknown) => toast(errorMessage(error), 'error'));
    // Recalculate whenever the manager changes an override.
  }, [overrides]);
  const change = (storyId: string, patch: { assigneeId?: string | null; sprintId?: number | null }) =>
    setOverrides((current) => ({ ...current, [storyId]: { ...current[storyId], ...patch } }));
  const apply = async () => {
    if (!data) return;
    const ok = await run({
      kind: 'apply-allocation',
      assignments: data.assignments.map((row) => ({
        storyId: row.storyId,
        assigneeId: row.assigneeId,
        sprintId: row.sprintId,
        manual: row.manual
      }))
    });
    if (ok) {
      onClose();
      navigate('/planning/board');
    }
  };
  const aha =
    data?.forecasts.filter((forecast) =>
      view.workspace.stories.some((story) => isDraft(story) && story.requirementId === forecast.id)
    ) ?? [];
  return (
    <Dialog
      wide
      title="Preview AI sprint allocation"
      onClose={onClose}
      footer={
        <>
          {Object.keys(overrides).length > 0 && <Btn onClick={() => setOverrides({})}>Reset to AI proposal</Btn>}
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn
            kind="primary"
            icon="check"
            onClick={() => void apply()}
            disabled={!data || !view.canManage || preview.isPending}
          >
            Apply draft allocation
          </Btn>
        </>
      }
    >
      <p className="small muted">
        The proposal respects skills, existing Jira commitments, leave, the support reserve and story dependencies.
        Change any engineer or start sprint; the schedule recalculates. Your changes are kept by later auto-allocations
        and recovery proposals.
      </p>
      {!data ? (
        <p className="muted">Calculating…</p>
      ) : (
        <>
          <div className="compare">
            {view.calendar.sprints.map((sprint) => {
              const totals = data.sprints[sprint.id];
              return (
                <div className="panel" key={sprint.id}>
                  <span className="small muted">{sprint.name}</span>
                  <strong>
                    {totals.used}/{totals.cap}h
                  </strong>
                  <Bar value={pct(totals.used, totals.cap)} label={`${sprint.name} scheduled`} />
                  <p className="section-note">{totals.cap - totals.used}h available</p>
                </div>
              );
            })}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Story</th>
                  <th>Engineer</th>
                  <th>Start sprint</th>
                  <th>Forecast finish</th>
                </tr>
              </thead>
              <tbody>
                {data.assignments.map((row) => (
                  <tr key={row.storyId} className={row.manual ? 'row-edited' : undefined}>
                    <td className="story-title">
                      <small>
                        {row.storyId} · {row.skill}
                      </small>
                      <strong>{row.title}</strong>
                    </td>
                    <td>
                      <select
                        aria-label={`Engineer for ${row.storyId}`}
                        value={row.assigneeId ?? ''}
                        disabled={!view.canManage}
                        onChange={(event) => change(row.storyId, { assigneeId: event.target.value || null })}
                      >
                        <option value="">Unassigned</option>
                        {row.qualified.map((id) => (
                          <option key={id} value={id}>
                            {member(id)?.name ?? id}
                          </option>
                        ))}
                      </select>
                      {row.manual && <small className="edited-tag">Edited by manager</small>}
                    </td>
                    <td>
                      <select
                        aria-label={`Start sprint for ${row.storyId}`}
                        value={row.sprintId ?? ''}
                        disabled={!view.canManage}
                        onChange={(event) =>
                          change(row.storyId, { sprintId: event.target.value ? Number(event.target.value) : null })
                        }
                      >
                        <option value="">Backlog</option>
                        {view.calendar.sprints.map((sprint) => (
                          <option key={sprint.id} value={sprint.id}>
                            S{sprint.id}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>{row.finish ? fmt(row.finish) : <span className="text-red">{row.reason}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="callout">
            <Icon name="ai" size={15} />{' '}
            {aha.map((forecast) => (
              <span key={forecast.id}>
                {forecast.id} forecast <strong>{fmt(forecast.end)}</strong> · target{' '}
                {fmt(view.workspace.requirements.find((req) => req.id === forecast.id)?.target)} ·{' '}
                <Pill>{forecast.status}</Pill>{' '}
              </span>
            ))}
            Imported Jira assignments are preserved. This is a draft, not a committed plan.
          </div>
        </>
      )}
    </Dialog>
  );
}

export function StoryDialog({
  storyId,
  requirementId,
  onClose
}: {
  storyId?: string;
  requirementId: string;
  onClose: () => void;
}) {
  const { view, run } = useRelay();
  const story = view.workspace.stories.find((entry) => entry.id === storyId);
  const req = view.workspace.requirements.find((entry) => entry.id === (story?.requirementId ?? requirementId));
  const draft = !story || isDraft(story);
  const [title, setTitle] = useState(story?.title ?? '');
  const [estimate, setEstimate] = useState(String(story?.estimate ?? 8));
  const [remaining, setRemaining] = useState(String(story?.remaining ?? story?.estimate ?? 8));
  const [skill, setSkill] = useState(story?.skill ?? 'Mobile');
  const [acceptance, setAcceptance] = useState(story?.acceptance ?? '');
  const [deps, setDeps] = useState<string[]>(story?.dependsOn ?? []);
  const others = view.workspace.stories.filter((entry) => entry.id !== storyId);
  const save = async () => {
    const ok = await run({
      kind: 'save-story',
      story: {
        id: story?.id,
        requirementId: req?.id ?? requirementId,
        title,
        estimate: Number(estimate),
        skill,
        dependsOn: deps,
        acceptance,
        ...(draft ? {} : { remaining: Number(remaining) })
      }
    });
    if (ok) onClose();
  };
  const remove = async () => {
    if (story && (await run({ kind: 'delete-story', storyId: story.id }))) onClose();
  };
  return (
    <Dialog
      title={story ? `Edit ${story.id}` : 'Create draft story'}
      onClose={onClose}
      footer={
        <>
          {story && draft && view.canManage && (
            <Btn kind="danger" onClick={() => void remove()}>
              Remove draft
            </Btn>
          )}
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="check" onClick={() => void save()} disabled={!view.canManage || !title.trim()}>
            Save story
          </Btn>
        </>
      }
    >
      <p className="small muted">
        {req?.id} · {req?.title}. Parent estimates include child work.
        {!draft && ' Imported Jira story: only the remaining estimate is planned here; edit the rest in Jira.'}
      </p>
      <div className="form-grid">
        <Field label="Story title" full>
          <input value={title} disabled={!draft} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label="Estimated effort (hours)">
          <input
            type="number"
            min={1}
            max={400}
            value={estimate}
            disabled={!draft}
            onChange={(event) => setEstimate(event.target.value)}
          />
        </Field>
        {!draft && (
          <Field label="Remaining estimate (hours)">
            <input
              type="number"
              min={0}
              max={400}
              value={remaining}
              onChange={(event) => setRemaining(event.target.value)}
            />
          </Field>
        )}
        <Field label="Required skill">
          <select value={skill} disabled={!draft} onChange={(event) => setSkill(event.target.value)}>
            {SKILLS.map((entry) => (
              <option key={entry}>{entry}</option>
            ))}
          </select>
        </Field>
        <Field label="Acceptance criteria" full>
          <textarea value={acceptance} disabled={!draft} onChange={(event) => setAcceptance(event.target.value)} />
        </Field>
        <Field label="Dependencies (must finish first)" full>
          <select
            multiple
            size={5}
            value={deps}
            disabled={!draft}
            onChange={(event) => setDeps([...event.target.selectedOptions].map((option) => option.value))}
          >
            {others.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.id} · {entry.title}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Dialog>
  );
}

export function ReviewDialog({ onClose }: { onClose: () => void }) {
  const { view, run, busy } = useRelay();
  const errors = view.review.filter((item) => item.level === 'error');
  const warnings = view.review.filter((item) => item.level === 'warning');
  const approve = async () => {
    if (await run({ kind: 'approve' })) onClose();
  };
  return (
    <Dialog
      wide
      title="Review sprint plan"
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Close</Btn>
          <Btn
            kind="primary"
            icon="check"
            onClick={() => void approve()}
            disabled={!view.canApprove || !view.canManage || view.workspace.stage !== 'Draft'}
          >
            Approve plan
          </Btn>
        </>
      }
    >
      <p className="muted small">
        Validate the shared capacity schedule before committing. Approval is recorded with your name in the activity
        history.
      </p>
      <div className="compare">
        <div className="panel">
          <span className="small muted">Stories</span>
          <strong>{view.workspace.stories.length}</strong>
          <Pill tone="blue">Reviewed scope</Pill>
        </div>
        <div className="panel">
          <span className="small muted">Blocking issues</span>
          <strong>{errors.length}</strong>
          <Pill tone={errors.length ? 'amber' : 'green'}>{errors.length ? 'Action needed' : 'Clear'}</Pill>
        </div>
        <div className="panel">
          <span className="small muted">Warnings</span>
          <strong>{warnings.length}</strong>
          <Pill tone={warnings.length ? 'amber' : 'green'}>{warnings.length ? 'Review' : 'None'}</Pill>
        </div>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Requirement</th>
              <th>Target</th>
              <th>Forecast</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {view.schedule.forecasts.map((forecast) => {
              const req = view.workspace.requirements.find((entry) => entry.id === forecast.id);
              return (
                <tr key={forecast.id}>
                  <td>{req?.title}</td>
                  <td>{fmt(req?.target)}</td>
                  <td>{fmt(forecast.end)}</td>
                  <td>
                    <Pill>{forecast.status}</Pill>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {view.review.length > 0 && (
        <ul className="review-list">
          {view.review.map((item, index) => {
            const story = item.storyId ? view.workspace.stories.find((entry) => entry.id === item.storyId) : undefined;
            const editable =
              view.canManage &&
              story &&
              !story.imported &&
              !story.published &&
              (story.assigneeId === null || story.sprintId === null);
            return (
              <li key={index} className={item.level}>
                <div className="review-issue-copy">
                  <Icon name={item.level === 'error' ? 'alert' : 'info'} size={14} />
                  <span>
                    <strong>{item.storyId ?? item.requirementId ?? 'Plan'}</strong> {item.message}
                  </span>
                </div>
                {editable && (
                  <div className="review-fix">
                    <label>
                      Owner
                      <select
                        aria-label={`Owner for ${story.id}`}
                        value={story.assigneeId ?? ''}
                        disabled={busy}
                        onChange={(event) =>
                          void run({ kind: 'assign-story', storyId: story.id, assigneeId: event.target.value || null })
                        }
                      >
                        <option value="">Choose engineer</option>
                        {view.workspace.members
                          .filter((member) => !member.loanOnly && member.skills.includes(story.skill))
                          .map((member) => (
                            <option key={member.id} value={member.id}>
                              {member.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Start sprint
                      <select
                        aria-label={`Start sprint for ${story.id}`}
                        value={story.sprintId ?? ''}
                        disabled={busy}
                        onChange={(event) =>
                          void run({
                            kind: 'assign-story',
                            storyId: story.id,
                            sprintId: event.target.value ? Number(event.target.value) : null
                          })
                        }
                      >
                        <option value="">Choose sprint</option>
                        {view.calendar.sprints.map((sprint) => (
                          <option key={sprint.id} value={sprint.id}>
                            {sprint.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="callout">
        {view.canApprove
          ? 'Every requirement meets its target, every story has an owner and sprint, and the engine found no dependency or capacity issue.'
          : 'Approval is blocked until new work is planned, every story has an owner and sprint, and target risks are resolved.'}
      </div>
    </Dialog>
  );
}

export function PublishDialog({ onClose }: { onClose: () => void }) {
  const { view, run } = useRelay();
  const drafts = view.workspace.stories.filter(isDraft);
  const mock = view.providers.jira === 'mock';
  const publish = async () => {
    if (await run({ kind: 'publish' })) onClose();
  };
  return (
    <Dialog
      title={`Publish approved plan to ${mock ? 'mock ' : ''}Jira`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="upload" onClick={() => void publish()} disabled={!view.canManage}>
            Confirm publish
          </Btn>
        </>
      }
    >
      <p>
        {mock
          ? 'Mock Jira is configured: the plan is recorded as published but no Jira issues are created.'
          : 'Jira issues will be created for each new story with owner and sprint.'}
      </p>
      <div className="compare">
        <div className="panel">
          <span className="small muted">New stories</span>
          <strong>{drafts.length}</strong>
        </div>
        <div className="panel">
          <span className="small muted">Already in Jira</span>
          <strong>{view.workspace.stories.length - drafts.length}</strong>
        </div>
        <div className="panel">
          <span className="small muted">Assignments</span>
          <strong>{view.workspace.stories.filter((story) => story.assigneeId).length}</strong>
        </div>
      </div>
      <div className="callout">
        <Icon name="shield" size={14} /> Human approval recorded. Publishing is the only write to Jira and needs manager
        rights.
      </div>
    </Dialog>
  );
}

export function SyncDialog({ storyId, onClose }: { storyId: string; onClose: () => void }) {
  const { view, run } = useRelay();
  const story = view.workspace.stories.find((entry) => entry.id === storyId);
  const [status, setStatus] = useState(story?.status ?? 'To do');
  const [logged, setLogged] = useState(String(story?.logged ?? 0));
  const [remaining, setRemaining] = useState(String(story?.remaining ?? story?.estimate ?? 0));
  const [readyOn, setReadyOn] = useState(story?.readyOn ?? '');
  const [blocker, setBlocker] = useState(story?.blocker ?? '');
  if (!story) return null;
  const save = async () => {
    const ok = await run({
      kind: 'sync-jira',
      storyId,
      status,
      logged: Number(logged),
      remaining: status === 'Closed' ? 0 : Number(remaining),
      readyOn: readyOn || null,
      blocker
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      title="Jira status refresh"
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="refresh" onClick={() => void save()} disabled={!view.canManage}>
            Apply refresh
          </Btn>
        </>
      }
    >
      <p className="small muted">
        {story.id} · {story.title}. Applying recalculates every planning view and returns an approved plan to Draft.
      </p>
      <div className="form-grid">
        <Field label="Status">
          <select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
            {STATUSES.map((entry) => (
              <option key={entry}>{entry}</option>
            ))}
          </select>
        </Field>
        <Field label="Logged hours">
          <input type="number" min={0} value={logged} onChange={(event) => setLogged(event.target.value)} />
        </Field>
        <Field label="Remaining estimate">
          <input
            type="number"
            min={0}
            value={status === 'Closed' ? '0' : remaining}
            disabled={status === 'Closed'}
            onChange={(event) => setRemaining(event.target.value)}
          />
        </Field>
        <Field label="Blocker expected resolution (optional)">
          <input type="date" value={readyOn ?? ''} onChange={(event) => setReadyOn(event.target.value)} />
        </Field>
        <Field label="Blocker detail (if blocked)" full>
          <textarea value={blocker} onChange={(event) => setBlocker(event.target.value)} />
        </Field>
      </div>
      <p className="demo-note">Closed forces remaining to zero. Open items need a positive remaining estimate.</p>
    </Dialog>
  );
}

export function MemberDialog({ memberId, onClose }: { memberId?: string; onClose: () => void }) {
  const { view, run } = useRelay();
  const existing = view.workspace.members.find((entry) => entry.id === memberId);
  const team = view.teamCalendar;
  const [name, setName] = useState(existing?.name ?? '');
  const [role, setRole] = useState(existing?.role ?? 'Engineer');
  const [work, setWork] = useState(String(existing?.work ?? team.hoursPerDay));
  const [skills, setSkills] = useState(existing?.skills.join(', ') ?? '');
  const [weekdays, setWeekdays] = useState<Weekday[]>(existing?.weekdays ?? team.workingWeekdays);
  const [location, setLocation] = useState(existing?.location ?? '');
  const sameWeek =
    weekdays.length === team.workingWeekdays.length && weekdays.every((day) => team.workingWeekdays.includes(day));
  const save = async () => {
    const ok = await run({
      kind: 'save-member',
      member: {
        id: existing?.id,
        name,
        role,
        work: Number(work),
        skills: skills
          .split(',')
          .map((skill) => skill.trim())
          .filter(Boolean),
        weekdays: sameWeek ? null : weekdays,
        location: location || null
      }
    });
    if (ok) onClose();
  };
  const remove = async () => {
    if (existing && (await run({ kind: 'remove-member', memberId: existing.id }))) onClose();
  };
  return (
    <Dialog
      title={existing ? 'Edit planning profile' : 'Add planning member'}
      onClose={onClose}
      footer={
        <>
          {existing && view.canManage && (
            <Btn kind="danger" onClick={() => void remove()}>
              Remove member
            </Btn>
          )}
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="check" onClick={() => void save()} disabled={!view.canManage}>
            Save member
          </Btn>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name">
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Role">
          <input value={role} onChange={(event) => setRole(event.target.value)} />
        </Field>
        <Field
          label={
            <>
              Daily working hours{' '}
              <Info text="Gross hours per working day, in half hours. The support reserve is deducted before scheduling." />
            </>
          }
        >
          <input
            type="number"
            min={1}
            max={12}
            step={0.5}
            value={work}
            onChange={(event) => setWork(event.target.value)}
          />
        </Field>
        <Field label="Skills (comma separated)">
          <input value={skills} placeholder="Mobile, API" onChange={(event) => setSkills(event.target.value)} />
        </Field>
        <Field
          label={
            <>
              Holiday calendar <Info text="Public holidays this person observes. Defaults to the team's location." />
            </>
          }
        >
          <select value={location} onChange={(event) => setLocation(event.target.value)}>
            <option value="">
              Team default ({view.calendar.locations.find((entry) => entry.id === team.location)?.name ?? team.location}
              )
            </option>
            {view.calendar.locations.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
        <FieldGroup
          label={
            <>
              Working days{' '}
              <Info text="Untick days for a part-time pattern. Capacity is zero on days this person does not work." />
            </>
          }
          full
        >
          <WeekdayPicker value={weekdays} onChange={setWeekdays} />
        </FieldGroup>
      </div>
      <p className="demo-note">
        Productive day: {Math.round(Number(work) * (1 - view.workspace.reserve / 100) * 2) / 2 || 0}h on{' '}
        {weekdays.length ? weekdayText(weekdays) : 'no days'}
        {sameWeek ? ' (team working week)' : ' · part-time pattern'}. Changes affect planner capacity only, never
        Workday records. Supported skills: {SKILLS.join(', ')}.
      </p>
    </Dialog>
  );
}

export function LeaveDialog({ memberId, onClose }: { memberId: string; onClose: () => void }) {
  const { view, run, member } = useRelay();
  const [start, setStart] = useState(view.workspace.asOf);
  const [end, setEnd] = useState(view.workspace.asOf);
  const [reason, setReason] = useState('Planned leave');
  const save = async () => {
    if (await run({ kind: 'add-leave', memberId, start, end, reason })) onClose();
  };
  return (
    <Dialog
      title={`Add leave · ${member(memberId)?.name ?? ''}`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="check" onClick={() => void save()} disabled={!view.canManage}>
            Save leave
          </Btn>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Start">
          <input type="date" value={start} onChange={(event) => setStart(event.target.value)} />
        </Field>
        <Field label="End">
          <input type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
        </Field>
        <Field label="Reason" full>
          <input value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

export function ValueDialog({
  title,
  label,
  initial,
  kind,
  onClose,
  numeric,
  hint
}: {
  title: string;
  label: string;
  initial: string;
  kind: 'set-goal' | 'set-reserve';
  onClose: () => void;
  numeric?: boolean;
  hint?: string;
}) {
  const { view, run } = useRelay();
  const [value, setValue] = useState(initial);
  const save = async () => {
    const ok = await run(kind === 'set-goal' ? { kind, goal: value } : { kind, reserve: Number(value) });
    if (ok) onClose();
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="check" onClick={() => void save()} disabled={!view.canManage}>
            Save
          </Btn>
        </>
      }
    >
      <label className="form-field">
        {label}
        {numeric ? (
          <input type="number" min={0} max={75} value={value} onChange={(event) => setValue(event.target.value)} />
        ) : (
          <textarea value={value} onChange={(event) => setValue(event.target.value)} />
        )}
      </label>
      {hint && <p className="demo-note">{hint}</p>}
    </Dialog>
  );
}

export const useDraftCount = () => {
  const { view } = useRelay();
  return useMemo(() => view.workspace.stories.filter(isDraft), [view]);
};
