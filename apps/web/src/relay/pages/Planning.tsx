import { Fragment, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ExecutionSummary, STATUSES, driverText } from '../components';
import { AllocationDialog, PublishDialog, ReviewDialog, ScenarioDialog, StoryDialog, SyncDialog } from '../dialogs';
import { useRelay } from '../RelayApp';
import type { Story } from '../types';
import { Avatar, Bar, Btn, Heading, Icon, Info, Kpi, Panel, Person, Pill, Tabs, fmt, pct, range } from '../ui';

type Tab = 'backlog' | 'board' | 'progress' | 'forecast' | 'roadmap';
const TABS: [Tab, string][] = [
  ['backlog', 'Backlog & stories'],
  ['board', 'Sprint board'],
  ['progress', 'Sprint progress'],
  ['forecast', 'Delivery forecast'],
  ['roadmap', 'Release roadmap']
];

const remaining = (story: Story) => (story.status === 'Closed' ? 0 : Math.max(0, story.remaining ?? story.estimate));
const isDraft = (story: Story) => !story.imported && !story.published;

type DialogState =
  | { kind: 'scenario' | 'allocation' | 'review' | 'publish' }
  | { kind: 'story'; storyId?: string; requirementId: string }
  | { kind: 'sync'; storyId: string };

function Stepper() {
  const { view } = useRelay();
  const drafts = view.workspace.stories.filter(isDraft);
  const generated =
    view.workspace.requirements.some((req) =>
      view.workspace.stories.some((story) => story.requirementId === req.id && isDraft(story))
    ) || view.workspace.stage !== 'Draft';
  const planned = drafts.length > 0 && drafts.every((story) => story.sprintId !== null);
  const current = !generated
    ? 1
    : !planned && view.workspace.stage === 'Draft'
      ? 2
      : view.workspace.stage === 'Draft'
        ? 3
        : 4;
  return (
    <div className="stepper" aria-label="Planning steps">
      {['Select requirement', 'Break down & estimate', 'Allocate work', 'Approve & publish'].map((label, index) => {
        const step = index + 1;
        const state =
          step < current || (step === 4 && view.workspace.stage === 'Published')
            ? 'done'
            : step === current
              ? 'current'
              : '';
        return (
          <div key={label} className={`step ${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="step-num">{state === 'done' ? <Icon name="check" size={14} /> : step}</span>
            {label}
          </div>
        );
      })}
    </div>
  );
}

function Backlog({ open }: { open: (dialog: DialogState) => void }) {
  const { view, run, busy, member } = useRelay();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const ws = view.workspace;
  const req = ws.requirements.find((entry) => entry.id === params.get('requirement')) ?? ws.requirements[0];
  const forecast = view.schedule.forecasts.find((entry) => entry.id === req.id);
  const stories = ws.stories.filter((story) => story.requirementId === req.id);
  const list = ws.requirements.filter(
    (entry) =>
      (priority === 'all' || entry.priority === priority) &&
      `${entry.id} ${entry.title}`.toLowerCase().includes(search.toLowerCase())
  );
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const subtaskCount = stories.reduce((sum, story) => sum + story.subtasks.length, 0);
  const draftCount = stories.filter(isDraft).length;
  return (
    <>
      <div className="toolbar">
        <div className="row">
          <input
            className="search"
            placeholder="Search requirements..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search requirements"
          />
          <select aria-label="Filter priority" value={priority} onChange={(event) => setPriority(event.target.value)}>
            <option value="all">All priorities</option>
            <option value="P1">P1</option>
            <option value="P2">P2</option>
            <option value="P3">P3</option>
          </select>
        </div>
        <span className="small muted">
          {ws.requirements.length} requirements · Aha! {view.providers.jira === 'mock' ? 'mock import' : 'import'}
        </span>
      </div>
      <div className="planner-grid">
        <Panel title="Aha! requirements" sub="Read-only product scope">
          <div className="req-list">
            {list.map((entry) => {
              const status = view.schedule.forecasts.find((item) => item.id === entry.id);
              return (
                <button
                  type="button"
                  key={entry.id}
                  className={`req-card ${entry.id === req.id ? 'active' : ''}`}
                  onClick={() => setParams({ requirement: entry.id })}
                >
                  <div className="row">
                    <span className="micro muted">{entry.id}</span>
                    <Pill>{entry.priority}</Pill>
                  </div>
                  <h3>{entry.title}</h3>
                  <div className="row">
                    <span className="small muted">
                      {status?.count ? `${status.effort}h · ${status.count} stories` : 'Not estimated'}
                    </span>
                    <Pill>{status?.status ?? 'Not planned'}</Pill>
                  </div>
                </button>
              );
            })}
            {!list.length && <p className="small muted empty-pad">No matches.</p>}
          </div>
        </Panel>
        <section className="panel">
          <div className="detail-intro">
            <div className="row">
              <Pill tone="purple">{req.id}</Pill>
              <Pill>{req.priority}</Pill>
              <Pill>{forecast?.status ?? 'Not planned'}</Pill>
              <span className="spacer" />
              <span className="small muted">
                Target {fmt(req.target)} · Epic {req.jira}
              </span>
            </div>
            <h2>{req.title}</h2>
            <p className="small muted">{req.description}</p>
            <div className="criteria">
              <h3>Acceptance criteria</h3>
              <ul>
                {req.criteria.map((criterion) => (
                  <li key={criterion}>{criterion}</li>
                ))}
              </ul>
            </div>
          </div>
          {stories.length ? (
            <>
              <div className="panel-head">
                <div>
                  <h2>Engineering breakdown</h2>
                  <p className="section-note">
                    {stories.length} stories · {stories.reduce((sum, story) => sum + story.estimate, 0)}h estimated ·{' '}
                    {subtaskCount} child items
                  </p>
                </div>
                {view.canManage && (
                  <Btn icon="plus" onClick={() => open({ kind: 'story', requirementId: req.id })}>
                    Add story
                  </Btn>
                )}
              </div>
              {draftCount > 0 && (
                <div className="callout callout-spaced">
                  <strong>Draft · editable estimates</strong> — {draftCount} stor{draftCount === 1 ? 'y is' : 'ies are'}{' '}
                  not yet in Jira. Created by the{' '}
                  {view.providers.breakdown.startsWith('ai:')
                    ? 'AI model and validated against the planning rules'
                    : 'deterministic breakdown template'}
                  . Review every estimate before allocating work. Each story has two subtasks whose effort is part of
                  the story estimate.
                </div>
              )}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Jira story</th>
                      <th>Skill</th>
                      <th>Remaining</th>
                      <th>Owner</th>
                      <th>Sprint</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {stories.map((story) => {
                      const isOpen = expanded.has(story.id);
                      const owner = member(story.assigneeId);
                      return (
                        <Fragment key={story.id}>
                          <tr>
                            <td className="story-title">
                              <button
                                type="button"
                                aria-label={`Expand ${story.id}`}
                                aria-expanded={isOpen}
                                className="table-action"
                                onClick={() => toggle(story.id)}
                                disabled={!story.subtasks.length}
                              >
                                <Icon name={isOpen ? 'expand' : 'chevron'} size={13} />
                              </button>
                              <small>
                                {story.id} {isDraft(story) && <span className="edited-tag">draft</span>}
                              </small>
                              <strong>{story.title}</strong>
                            </td>
                            <td>
                              <span className="tag">{story.skill}</span>
                            </td>
                            <td>
                              <strong>{remaining(story)}h</strong>
                              <small>
                                {story.estimate}h original · {story.status}
                              </small>
                            </td>
                            <td>{owner ? <Person member={owner} /> : <span className="muted">Unassigned</span>}</td>
                            <td>{story.sprintId ? `S${story.sprintId}` : 'Backlog'}</td>
                            <td>
                              {view.canManage && (
                                <button
                                  type="button"
                                  title={`Edit ${story.id}`}
                                  aria-label={`Edit ${story.id}`}
                                  className="table-action"
                                  onClick={() => open({ kind: 'story', storyId: story.id, requirementId: req.id })}
                                >
                                  <Icon name="edit" size={16} />
                                </button>
                              )}
                            </td>
                          </tr>
                          {isOpen &&
                            story.subtasks.map((subtask) => (
                              <tr className="subrow" key={subtask.id}>
                                <td className="story-title">
                                  <small>{subtask.id}</small>
                                  <div>{subtask.title}</div>
                                </td>
                                <td>{subtask.type ?? 'Subtask'}</td>
                                <td>{subtask.effort}h</td>
                                <td colSpan={3}>Included in parent estimate</td>
                              </tr>
                            ))}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="footer-actions">
                <span className="small muted">
                  {stories.filter((story) => story.sprintId).length}/{stories.length} allocated · Child effort is not
                  double counted
                </span>
                {view.canManage && (
                  <Btn kind="primary" icon="ai" onClick={() => open({ kind: 'allocation' })}>
                    Build sprint plan
                  </Btn>
                )}
              </div>
            </>
          ) : (
            <div className="empty">
              <div className="big-icon">
                <Icon name="ai" size={30} />
              </div>
              <h3>From requirement to engineering plan</h3>
              <p>
                Generate a structured draft with implementation stories, estimates, skills, dependencies and acceptance
                criteria. Review every item before allocating work.
              </p>
              {view.canManage ? (
                <div className="row row-center">
                  <Btn
                    kind="primary"
                    icon="ai"
                    disabled={busy}
                    onClick={() => void run({ kind: 'generate-breakdown', requirementId: req.id })}
                  >
                    {busy ? 'Generating…' : 'Generate stories with AI'}
                  </Btn>
                  <Btn icon="plus" onClick={() => open({ kind: 'story', requirementId: req.id })}>
                    Add manually
                  </Btn>
                </div>
              ) : (
                <p className="small muted">Only the team manager can create stories.</p>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function Board({ open }: { open: (dialog: DialogState) => void }) {
  const { view, run, member } = useRelay();
  const ws = view.workspace;
  const [dragging, setDragging] = useState<string>();
  const waiting = ws.stories.filter((story) => !story.sprintId);
  const move = (storyId: string, sprintId: number | null) => void run({ kind: 'assign-story', storyId, sprintId });
  return (
    <>
      <div className="toolbar">
        <div className="row">
          <Pill tone={ws.stage === 'Published' ? 'green' : 'purple'}>{ws.stage} plan</Pill>
          <span className="small muted">
            {view.canManage ? 'Drag cards between sprints or use the sprint selector on each card.' : 'Read-only view.'}
          </span>
        </div>
        {view.canManage && (
          <div className="row">
            <Btn kind="ai" icon="ai" onClick={() => open({ kind: 'allocation' })}>
              Auto allocate
            </Btn>
            <Btn kind="primary" icon="check" onClick={() => open({ kind: 'review' })}>
              Review & approve
            </Btn>
          </div>
        )}
      </div>
      {waiting.length > 0 && (
        <div className="callout">
          {waiting.length} unallocated stor{waiting.length === 1 ? 'y' : 'ies'} (
          {waiting.reduce((sum, story) => sum + story.estimate, 0)}h): {waiting.map((story) => story.id).join(', ')}.
          Use Auto allocate or drag them into a sprint.
        </div>
      )}
      <div className="sprint-board">
        {view.calendar.sprints.map((sprint) => {
          const stories = ws.stories.filter((story) => story.sprintId === sprint.id);
          const totals = view.perSprint[sprint.id]?.totals ?? { cap: 0, used: 0 };
          return (
            <div
              className={`lane ${dragging ? 'lane-target' : ''}`}
              key={sprint.id}
              onDragOver={(event) => view.canManage && event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData('text/plain');
                setDragging(undefined);
                if (id) move(id, sprint.id);
              }}
            >
              <div className="lane-head">
                <div className="row">
                  <h3>{sprint.name}</h3>
                  <span className="count">{stories.length}</span>
                </div>
                <p className="section-note">
                  {range(sprint)} · {view.perSprint[sprint.id]?.workingDays ?? sprint.days.length} working days
                </p>
                <Bar value={pct(totals.used, totals.cap)} label={`${sprint.name} scheduled`} />
                <div className="row lane-numbers">
                  <span>{totals.used}h scheduled</span>
                  <span>{totals.cap - totals.used}h free</span>
                </div>
              </div>
              {stories.map((story) => {
                const req = ws.requirements.find((entry) => entry.id === story.requirementId);
                const result = view.schedule.result[story.id];
                const carries = result?.ok && result.endSprint !== null && result.endSprint > sprint.id;
                const editable = view.canManage && story.status !== 'Closed' && !story.imported;
                return (
                  <article
                    className="story-card"
                    key={story.id}
                    draggable={editable}
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/plain', story.id);
                      setDragging(story.id);
                    }}
                    onDragEnd={() => setDragging(undefined)}
                  >
                    <div className="row">
                      <span className="micro muted">
                        <Icon name="story" size={12} /> {story.id}
                      </span>
                      <Pill>{isDraft(story) ? 'Draft' : story.status}</Pill>
                    </div>
                    <h3>{story.title}</h3>
                    <div className="small muted">
                      <i className="legend-dot" style={{ background: req?.color }} /> {req?.id} · {story.skill}
                    </div>
                    <div className="row">
                      <div className="person">
                        <Avatar member={member(story.assigneeId)} />
                        {member(story.assigneeId)?.name.split(' ')[0] ?? 'Unassigned'}
                      </div>
                      <strong className="small">{remaining(story)}h left</strong>
                      {editable && (
                        <button
                          type="button"
                          className="table-action"
                          title={`Edit ${story.id}`}
                          aria-label={`Edit ${story.id}`}
                          onClick={() => open({ kind: 'story', storyId: story.id, requirementId: story.requirementId })}
                        >
                          <Icon name="edit" size={14} />
                        </button>
                      )}
                    </div>
                    {editable && (
                      <select
                        className="inline-select"
                        aria-label={`Sprint for ${story.id}`}
                        value={story.sprintId ?? ''}
                        onChange={(event) => move(story.id, event.target.value ? Number(event.target.value) : null)}
                      >
                        <option value="">Backlog</option>
                        {view.calendar.sprints.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="divider" />
                    <div className={`small ${carries ? 'text-red' : 'muted'}`}>
                      {result?.ok
                        ? result.closed
                          ? `Closed · ${fmt(result.endDate)}`
                          : `${fmt(result.startDate)} → ${fmt(result.endDate)}${carries ? ' · spans into a later sprint' : ''}`
                        : (result?.reason ?? 'Not scheduled')}
                    </div>
                  </article>
                );
              })}
              {!stories.length && <div className="empty-lane">Drop a story here</div>}
            </div>
          );
        })}
      </div>
      <p className="demo-note">
        Cards sit in their starting sprint. A story that spans into a later sprint is flagged at review so you can split
        it before publishing — it is not counted as carry-over until the sprint actually ends.
      </p>
    </>
  );
}

function Progress({ open }: { open: (dialog: DialogState) => void }) {
  const { view, sprint, member } = useRelay();
  const [params] = useSearchParams();
  const focusJira = params.get('jira');
  const [status, setStatus] = useState('all');
  const [person, setPerson] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const per = view.perSprint[sprint.id];
  const rows = per.progress.rows.filter(
    (row) =>
      (!focusJira || row.id.toLowerCase() === focusJira.toLowerCase()) &&
      (status === 'all' || row.status === status) &&
      (person === 'all' || row.assigneeId === person)
  );
  const bugs = per.progress.rows.reduce((sum, row) => sum + row.subtasks.filter((sub) => sub.type === 'Bug').length, 0);
  return (
    <>
      <ExecutionSummary showLink={false} />
      {focusJira && (
        <div className="callout callout-focus">
          <Icon name="story" size={15} /> Focused mock Jira item <strong>{focusJira}</strong>. Clear the URL filter to
          return to the full sprint list.
        </div>
      )}
      <div className="grid-2">
        <Panel title="Effort reconciliation" sub="Jira estimates vs logged work">
          <div className="panel-body stat-strip">
            <div>
              <strong>{per.progress.estimated}h</strong>
              <small>Original estimate</small>
            </div>
            <div>
              <strong>{per.progress.logged}h</strong>
              <small>Logged</small>
            </div>
            <div>
              <strong>{per.progress.remaining}h</strong>
              <small>Remaining</small>
            </div>
            <div>
              <strong>{bugs}</strong>
              <small>Bugs</small>
            </div>
          </div>
        </Panel>
        <Panel title="Carry-over forecast" sub={`Work forecast to finish after ${fmt(sprint.end)}`}>
          <div className="panel-body">
            {per.carryover.length ? (
              per.carryover.map((row) => (
                <div className="setting-row" key={row.id}>
                  <div>
                    <strong>
                      {row.id} · {row.title}
                    </strong>
                    <p className="section-note">{row.reason ?? `Finishes ${fmt(row.finish)}`}</p>
                  </div>
                  <strong className="text-red">{row.carry}h</strong>
                </div>
              ))
            ) : (
              <p className="small muted">No carry-over forecast for {sprint.name}.</p>
            )}
          </div>
        </Panel>
      </div>
      <Panel title="Jira work items" sub={`${sprint.name} · published stories with owner, status and effort`}>
        <div className="jira-toolbar">
          <select aria-label="Filter status" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">All statuses</option>
            {STATUSES.map((entry) => (
              <option key={entry}>{entry}</option>
            ))}
          </select>
          <select aria-label="Filter owner" value={person} onChange={(event) => setPerson(event.target.value)}>
            <option value="all">All owners</option>
            {view.workspace.members.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
          <span className="small muted">{rows.length} items</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Story</th>
                <th>Owner</th>
                <th>Status</th>
                <th>Estimate</th>
                <th>Logged</th>
                <th>Remaining</th>
                <th>Forecast</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const result = view.schedule.result[row.id];
                const isOpen = expanded.has(row.id);
                return (
                  <Fragment key={row.id}>
                    <tr>
                      <td className="story-title">
                        <button
                          type="button"
                          className="table-action"
                          aria-label={`Expand ${row.id}`}
                          aria-expanded={isOpen}
                          disabled={!row.subtasks.length}
                          onClick={() =>
                            setExpanded((current) => {
                              const next = new Set(current);
                              if (next.has(row.id)) next.delete(row.id);
                              else next.add(row.id);
                              return next;
                            })
                          }
                        >
                          <Icon name={isOpen ? 'expand' : 'chevron'} size={13} />
                        </button>
                        <small>
                          {row.id} · {row.requirementId}
                        </small>
                        <strong>{row.title}</strong>
                        {row.blocker && (
                          <small className="blocker-text">
                            {row.blocker}
                            {row.readyOn ? ` · expected ${fmt(row.readyOn)}` : ''}
                          </small>
                        )}
                      </td>
                      <td>
                        {member(row.assigneeId) ? (
                          <Person member={member(row.assigneeId)} />
                        ) : (
                          <span className="muted">Unassigned</span>
                        )}
                      </td>
                      <td>
                        <Pill>{row.status}</Pill>
                      </td>
                      <td>{row.estimate}h</td>
                      <td>{row.logged}h</td>
                      <td>
                        <strong>{row.remaining}h</strong>
                      </td>
                      <td>
                        {result?.ok
                          ? `${fmt(result.endDate)}${result.endSprint !== null && result.endSprint > sprint.id ? ' · carry-over' : ''}`
                          : (result?.reason ?? '—')}
                      </td>
                      <td>
                        {view.canManage && (
                          <Btn kind="ghost" icon="refresh" onClick={() => open({ kind: 'sync', storyId: row.id })}>
                            Sync update
                          </Btn>
                        )}
                      </td>
                    </tr>
                    {isOpen &&
                      row.subtasks.map((subtask) => (
                        <tr className="subrow" key={subtask.id}>
                          <td className="story-title">
                            <small>{subtask.id}</small>
                            <div>{subtask.title}</div>
                          </td>
                          <td>{member(row.assigneeId)?.name ?? 'Unassigned'} (parent)</td>
                          <td>{subtask.type ?? 'Subtask'}</td>
                          <td>{subtask.effort}h</td>
                          <td colSpan={4}>Included in parent effort · not counted separately</td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
              {!rows.length && (
                <tr>
                  <td colSpan={8} className="muted">
                    No published Jira work matches the filters.{' '}
                    {per.progress.draftsInSprint
                      ? `${per.progress.draftsInSprint} draft stories are planned but not yet published.`
                      : ''}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

function Forecast({ open }: { open: (dialog: DialogState) => void }) {
  const { view, member } = useRelay();
  const ws = view.workspace;
  const forecasts = view.schedule.forecasts;
  const firstActive = forecasts.find((entry) => entry.count > 0)?.id ?? ws.requirements[0]?.id;
  const [requirement, setRequirement] = useState(firstActive);
  const stories = ws.stories.filter((story) => story.requirementId === requirement);
  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Multi-sprint delivery forecast</h2>
          <p className="section-note">Deterministic schedule · {ws.reserve}% reserve · shared resource pool</p>
        </div>
        <div className="row">
          <Btn kind="ai" icon="chart" onClick={() => open({ kind: 'scenario' })}>
            Simulate leave
          </Btn>
          {view.canManage && (
            <Btn kind="primary" icon="check" onClick={() => open({ kind: 'review' })}>
              Review plan
            </Btn>
          )}
        </div>
      </div>
      <div className="grid-even">
        <Kpi
          label="Scheduled requirements"
          value={`${forecasts.filter((entry) => entry.end).length} / ${forecasts.length}`}
          foot="Complete modelled allocations"
          icon="layers"
          tip="Requirements whose every open story has an owner and a finish date."
        />
        <Kpi
          label="Target risk"
          value={`${forecasts.filter((entry) => entry.status === 'At risk').length}`}
          foot="Forecast exceeds requested date"
          icon="alert"
          tip="Requirements whose forecast finish is after the requested target date."
        />
      </div>
      <Panel title="Engineering roadmap" sub="Hours per requirement per sprint · actual scheduled work">
        <div className="timeline">
          <div className="timeline-grid">
            <div className="timeline-head">Requirement</div>
            {view.calendar.sprints.map((sprint) => (
              <div className="timeline-head" key={sprint.id}>
                <strong>{sprint.name}</strong>
                <br />
                {range(sprint)}
              </div>
            ))}
            <div className="timeline-head">Forecast</div>
            {ws.requirements.map((req) => {
              const forecast = forecasts.find((entry) => entry.id === req.id);
              const road = view.roadmap.find((entry) => entry.requirementId === req.id);
              return (
                <Fragment key={req.id}>
                  <div>
                    <span className="micro muted">
                      {req.id} · {req.priority}
                    </span>
                    <div className="timeline-name">{req.title}</div>
                    <span className="micro muted">Target {fmt(req.target)}</span>
                  </div>
                  {view.calendar.sprints.map((sprint) => {
                    const hours = road?.hoursBySprint[sprint.id] ?? 0;
                    return (
                      <div className="timeline-cell" key={sprint.id}>
                        {hours ? (
                          <div
                            className="timeline-block"
                            style={{
                              background: `${req.color}22`,
                              color: req.color,
                              borderLeft: `3px solid ${req.color}`
                            }}
                          >
                            {hours}h
                          </div>
                        ) : (
                          <span className="micro muted">—</span>
                        )}
                      </div>
                    );
                  })}
                  <div>
                    <strong className="small">{fmt(forecast?.end)}</strong>
                    <div>
                      <Pill>{forecast?.status ?? 'Not planned'}</Pill>
                    </div>
                  </div>
                </Fragment>
              );
            })}
          </div>
        </div>
      </Panel>
      <div className="spacer-v" />
      <Panel
        title="Forecast evidence"
        sub="Why each story starts and finishes when it does"
        action={
          <select
            aria-label="Evidence requirement"
            value={requirement}
            onChange={(event) => setRequirement(event.target.value)}
          >
            {ws.requirements.map((req) => (
              <option key={req.id} value={req.id}>
                {req.id} · {req.title}
              </option>
            ))}
          </select>
        }
      >
        <div className="callout callout-spaced">
          <strong>How to read this:</strong> each row is one story. The scheduler gives it to the owner shown, starting
          on the first working day when the owner has free hours <em>and</em> every dependency has finished. “Why this
          start” names the constraint that set the start date. The requirement finishes when its last story finishes.
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Story</th>
                <th>
                  Skill / owner{' '}
                  <Info text="Owner chosen by the plan (manual choices are kept). Only engineers with the required skill qualify." />
                </th>
                <th>
                  Remaining{' '}
                  <Info text="Hours still to do: Jira remaining estimate for published work, the estimate for drafts." />
                </th>
                <th>
                  Start <Info text="First working day with work booked for this story." />
                </th>
                <th>
                  Finish{' '}
                  <Info text="Last working day with work booked. Weekends, holidays, leave and the reserve are excluded." />
                </th>
                <th>
                  Depends on <Info text="Stories that must finish before this one can start." />
                </th>
                <th>
                  Why this start{' '}
                  <Info text="The constraint that fixed the start: a dependency, the owner's existing workload, a blocker, the requested sprint or today's snapshot." />
                </th>
              </tr>
            </thead>
            <tbody>
              {stories.map((story) => {
                const result = view.schedule.result[story.id];
                return (
                  <tr key={story.id}>
                    <td className="story-title">
                      <small>{story.id}</small>
                      <strong>{story.title}</strong>
                    </td>
                    <td>
                      {story.skill} ·{' '}
                      {result?.ok ? (member(result.person)?.name.split(' ')[0] ?? 'Unassigned') : 'Unassigned'}
                    </td>
                    <td>{remaining(story)}h</td>
                    <td>{result?.ok ? fmt(result.startDate) : '—'}</td>
                    <td>
                      {result?.ok ? (
                        fmt(result.endDate)
                      ) : (
                        <span className="text-red">{result?.reason ?? 'Not scheduled'}</span>
                      )}
                    </td>
                    <td>{story.dependsOn.join(', ') || 'None'}</td>
                    <td>{result?.ok ? (result.closed ? 'Already closed' : driverText(result.driver)) : '—'}</td>
                  </tr>
                );
              })}
              {!stories.length && (
                <tr>
                  <td colSpan={7}>Generate and allocate {requirement} to see its delivery evidence.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
      <p className="demo-note">
        Forecasts are estimates from the current data, not guarantees. Weekends and holidays are excluded; dependencies
        are enforced at whole-day granularity.
      </p>
    </>
  );
}

function Roadmap() {
  const { view, run } = useRelay();
  const ws = view.workspace;
  const sprints = view.calendar.sprints;
  const sprintName = (id: number | null | undefined) => sprints.find((entry) => entry.id === id)?.name ?? '—';
  return (
    <>
      <div className="callout callout-spaced">
        <strong>Decide when each requirement is delivered.</strong> Choose the earliest sprint work may start and the
        sprint it must finish in. The finish sprint sets the target to that sprint’s last day; the scheduler then shows
        whether the team can make it. Requirements without stories are planned once they are broken down.
      </div>
      <Panel title="Release roadmap" sub={`${ws.requirements.length} Aha! requirements · ${sprints.length} sprints`}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Requirement</th>
                <th>
                  Start sprint <Info text="Earliest sprint the scheduler may place this requirement's stories in." />
                </th>
                <th>
                  Finish by <Info text="Target sprint. The requested date becomes the last day of this sprint." />
                </th>
                {sprints.map((sprint) => (
                  <th key={sprint.id}>{sprint.name}</th>
                ))}
                <th>Forecast finish</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {ws.requirements.map((req) => {
                const road = view.roadmap.find((entry) => entry.requirementId === req.id);
                const forecast = view.schedule.forecasts.find((entry) => entry.id === req.id);
                return (
                  <tr key={req.id}>
                    <td className="story-title">
                      <small>
                        {req.id} · {req.priority} · target {fmt(req.target)}
                      </small>
                      <strong>{req.title}</strong>
                    </td>
                    <td>
                      <select
                        className="inline-select"
                        aria-label={`Start sprint for ${req.id}`}
                        disabled={!view.canManage}
                        value={req.startSprint ?? ''}
                        onChange={(event) =>
                          void run({
                            kind: 'plan-requirement',
                            requirementId: req.id,
                            startSprint: event.target.value ? Number(event.target.value) : null
                          })
                        }
                      >
                        <option value="">Any</option>
                        {sprints.map((sprint) => (
                          <option key={sprint.id} value={sprint.id}>
                            {sprint.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        className="inline-select"
                        aria-label={`Finish sprint for ${req.id}`}
                        disabled={!view.canManage}
                        value={req.targetSprint ?? ''}
                        onChange={(event) =>
                          void run({
                            kind: 'plan-requirement',
                            requirementId: req.id,
                            targetSprint: event.target.value ? Number(event.target.value) : null
                          })
                        }
                      >
                        <option value="">Requested date</option>
                        {sprints.map((sprint) => (
                          <option key={sprint.id} value={sprint.id}>
                            {sprint.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    {sprints.map((sprint) => (
                      <td key={sprint.id}>
                        {road?.hoursBySprint[sprint.id] ? (
                          `${road.hoursBySprint[sprint.id]}h`
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    ))}
                    <td>
                      {fmt(forecast?.end)}
                      <small>{road?.finishSprint ? sprintName(road.finishSprint) : 'Not scheduled'}</small>
                    </td>
                    <td>
                      <Pill>{forecast?.status ?? 'Not planned'}</Pill>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

export function PlanningPage() {
  const { view } = useRelay();
  const navigate = useNavigate();
  const params = useParams();
  const [dialog, setDialog] = useState<DialogState>();
  const tab = useMemo<Tab>(
    () => (TABS.some(([id]) => id === params.tab) ? (params.tab as Tab) : 'backlog'),
    [params.tab]
  );
  const stage = view.workspace.stage;
  return (
    <>
      <Heading
        eyebrow="Delivery planning"
        title="Sprint planning"
        sub="Turn product requirements into executable engineering plans."
        actions={
          <>
            <Btn icon="chart" onClick={() => setDialog({ kind: 'scenario' })}>
              Simulate change
            </Btn>
            {view.canManage && (
              <Btn
                kind="primary"
                icon="check"
                onClick={() => setDialog({ kind: stage === 'Approved' ? 'publish' : 'review' })}
              >
                {stage === 'Approved'
                  ? `Publish to ${view.providers.jira === 'mock' ? 'mock ' : ''}Jira`
                  : 'Review plan'}
              </Btn>
            )}
          </>
        }
      />
      <Stepper />
      <Tabs items={TABS} current={tab} onChange={(next) => navigate(`/planning/${next}`)} />
      {tab === 'backlog' && <Backlog open={setDialog} />}
      {tab === 'board' && <Board open={setDialog} />}
      {tab === 'progress' && <Progress open={setDialog} />}
      {tab === 'forecast' && <Forecast open={setDialog} />}
      {tab === 'roadmap' && <Roadmap />}
      {dialog?.kind === 'scenario' && <ScenarioDialog onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'allocation' && <AllocationDialog onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'review' && <ReviewDialog onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'publish' && <PublishDialog onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'story' && (
        <StoryDialog
          storyId={dialog.storyId}
          requirementId={dialog.requirementId}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.kind === 'sync' && <SyncDialog storyId={dialog.storyId} onClose={() => setDialog(undefined)} />}
    </>
  );
}
