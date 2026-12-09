import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ExecutionSummary } from '../components';
import { LeaveDialog, MemberDialog, ScenarioDialog, ValueDialog } from '../dialogs';
import { useRelay } from '../RelayApp';
import { Bar, Btn, Heading, Icon, Kpi, Panel, Person, Pill, Tabs, fmt, pct, weekdayText } from '../ui';

type Tab = 'capacity' | 'people' | 'assignments';
const TABS: [Tab, string][] = [
  ['capacity', 'Capacity & skills'],
  ['people', 'People & availability'],
  ['assignments', 'Jira assignments']
];

type DialogState =
  | { kind: 'member'; memberId?: string }
  | { kind: 'leave'; memberId: string }
  | { kind: 'reserve' }
  | { kind: 'scenario' };

function Assignments() {
  const { view, sprint } = useRelay();
  const ws = view.workspace;
  const rows = view.perSprint[sprint.id].progress.rows;
  return (
    <>
      <ExecutionSummary />
      <div className="spacer-v" />
      <div className="team-grid">
        {ws.members.map((member) => {
          const mine = rows.filter((row) => row.assigneeId === member.id);
          const drafts = ws.stories.filter(
            (story) =>
              story.assigneeId === member.id && story.sprintId === sprint.id && !story.imported && !story.published
          );
          const open = mine.filter((row) => row.status !== 'Closed');
          const closed = mine.filter((row) => row.status === 'Closed');
          const bugs = mine.reduce((sum, row) => sum + row.subtasks.filter((sub) => sub.type === 'Bug').length, 0);
          return (
            <section className="panel member-card" key={member.id}>
              <div className="row">
                <Person
                  member={member}
                  sub={member.loanOnly ? `On loan from ${member.homeTeam ?? 'another team'}` : undefined}
                />
                <span className="small muted">
                  {open.length} open · {closed.length} closed · {bugs} bugs
                </span>
              </div>
              {mine.map((row) => (
                <div className="assignment-item" key={row.id}>
                  <div>
                    <small className="muted">
                      {row.id} · {row.requirementId}
                    </small>
                    <strong>{row.title}</strong>
                  </div>
                  <div className="right">
                    <Pill>{row.status}</Pill>
                    <small className="muted">{row.remaining}h left</small>
                  </div>
                </div>
              ))}
              {drafts.map((story) => (
                <div className="assignment-item" key={story.id}>
                  <div>
                    <small className="muted">
                      {story.id} · {story.requirementId}
                    </small>
                    <strong>{story.title}</strong>
                  </div>
                  <div className="right">
                    <Pill tone="purple">Draft</Pill>
                    <small className="muted">{story.estimate}h planned</small>
                  </div>
                </div>
              ))}
              {!mine.length && !drafts.length && (
                <p className="small muted idle-note">
                  <Icon name="alert" size={13} /> No work in {sprint.name}. Offer this capacity on the exchange or plan
                  new work.
                </p>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

export function TeamPage() {
  const { view, sprint, run } = useRelay();
  const navigate = useNavigate();
  const params = useParams();
  const [dialog, setDialog] = useState<DialogState>();
  const tab: Tab = TABS.some(([id]) => id === params.tab) ? (params.tab as Tab) : 'capacity';
  const ws = view.workspace;
  const per = view.perSprint[sprint.id];
  const loads = view.schedule.utilization[sprint.id] ?? [];
  const idle = loads.filter((load) => load.cap > 0 && load.used === 0).length;
  return (
    <>
      <Heading
        eyebrow="Resource planning"
        title="My team"
        sub="Manage effective capacity, skills and planned availability."
        actions={
          <>
            <Btn icon="layers" onClick={() => navigate('/exchange')}>
              Capacity exchange
            </Btn>
            {view.canManage && (
              <Btn icon="plus" onClick={() => setDialog({ kind: 'member' })}>
                Add team member
              </Btn>
            )}
            <Btn kind="primary" icon="calendar" onClick={() => setDialog({ kind: 'scenario' })}>
              Simulate leave
            </Btn>
          </>
        }
      />
      <Tabs items={TABS} current={tab} onChange={(next) => navigate(`/team/${next}`)} />
      {tab === 'assignments' ? (
        <Assignments />
      ) : (
        <>
          <div className="kpis">
            <Kpi
              label="Team members"
              value={ws.members.filter((member) => !member.loanOnly).length}
              foot={`${ws.members.filter((member) => member.loanOnly).length} visiting on loan`}
              icon="team"
              tip="Planning roster. Visiting engineers on loan are counted separately."
            />
            <Kpi
              label="Remaining capacity"
              value={`${per.totals.cap}h`}
              foot={`${sprint.name} · after leave and reserve`}
              icon="clock"
              tip="Working hours left in the sprint after leave, holidays, loans and the support reserve."
            />
            <Kpi
              label="Scheduled effort"
              value={`${per.totals.used}h`}
              foot="Across concurrent requirements"
              icon="layers"
              tip="Hours the scheduler booked in this sprint."
            />
            <Kpi
              label="Bandwidth"
              value={`${per.totals.cap - per.totals.used}h`}
              foot={idle ? `${idle} engineer${idle === 1 ? '' : 's'} without work` : 'Unreserved scheduled capacity'}
              icon="chart"
              tip="Unbooked hours. Engineers with no work at all can be offered to other teams on the Capacity exchange."
            />
          </div>
          <div className="team-grid">
            {ws.members.map((member) => {
              const load = loads.find((entry) => entry.id === member.id) ?? { cap: 0, used: 0 };
              const days = member.weekdays ?? view.teamCalendar.workingWeekdays;
              const partTime =
                member.work < view.teamCalendar.hoursPerDay || days.length < view.teamCalendar.workingWeekdays.length;
              const location = member.location
                ? (view.calendar.locations.find((entry) => entry.id === member.location)?.name ?? member.location)
                : undefined;
              return (
                <section className="panel member-card" key={member.id}>
                  <div className="row">
                    <Person
                      member={member}
                      sub={member.loanOnly ? `Visiting from ${member.homeTeam ?? 'another team'}` : undefined}
                    />
                    {view.canManage && !member.loanOnly && (
                      <button
                        type="button"
                        title={`Edit ${member.name}`}
                        aria-label={`Edit ${member.name}`}
                        className="icon-btn"
                        onClick={() => setDialog({ kind: 'member', memberId: member.id })}
                      >
                        <Icon name="edit" size={15} />
                      </button>
                    )}
                  </div>
                  <div className="tags">
                    {member.skills.map((skill) => (
                      <span className="tag" key={skill}>
                        {skill}
                      </span>
                    ))}
                    {!member.loanOnly && partTime && (
                      <span className="tag tag-pattern">
                        Part-time · {weekdayText(days)} · {member.work}h
                      </span>
                    )}
                    {!member.loanOnly && location && <span className="tag tag-pattern">{location}</span>}
                  </div>
                  {tab === 'capacity' ? (
                    <>
                      <div className="team-metrics">
                        <div>
                          <strong>{load.used}h</strong>
                          <small>Scheduled</small>
                        </div>
                        <div>
                          <strong>{load.cap}h</strong>
                          <small>Effective</small>
                        </div>
                        <div>
                          <strong>{load.cap - load.used}h</strong>
                          <small>Available</small>
                        </div>
                      </div>
                      <Bar value={pct(load.used, load.cap)} label={`${member.name} utilisation`} />
                      {Object.keys(member.lentDays ?? {}).length > 0 && (
                        <p className="small muted">Partly lent to another team — see Capacity exchange.</p>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="small muted">
                        {member.work}h gross per working day ·{' '}
                        {weekdayText(member.weekdays ?? view.teamCalendar.workingWeekdays)} · {ws.reserve}% reserve
                      </p>
                      <div className="divider" />
                      <strong className="small">Planned leave</strong>
                      {member.leave.length ? (
                        member.leave.map((leave, index) => (
                          <div className="setting-row" key={`${leave.start}-${leave.end}`}>
                            <span>
                              {fmt(leave.start)} – {fmt(leave.end)}
                              {leave.reason ? ` · ${leave.reason}` : ''}
                            </span>
                            {view.canManage && (
                              <button
                                type="button"
                                className="link"
                                onClick={() => void run({ kind: 'remove-leave', memberId: member.id, index })}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="small muted">No planned leave</p>
                      )}
                      {view.canManage && !member.loanOnly && (
                        <Btn icon="plus" onClick={() => setDialog({ kind: 'leave', memberId: member.id })}>
                          Add leave
                        </Btn>
                      )}
                    </>
                  )}
                  <div className="leave-line">
                    {member.leave.length ? (
                      member.leave.map((leave) => `${fmt(leave.start)}–${fmt(leave.end)} leave`).join(', ')
                    ) : (
                      <span className="muted">No leave recorded</span>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
          <div className="spacer-v" />
          <Panel title="Planning policy" sub="Effective capacity is recalculated after every change">
            <div className="panel-body">
              <div className="setting-row">
                <div>
                  <strong>Support, meetings & administration reserve</strong>
                  <p className="section-note">Deducted from daily working hours before scheduling.</p>
                </div>
                <Pill tone="blue">{ws.reserve}%</Pill>
                {view.canManage && (
                  <Btn icon="edit" onClick={() => setDialog({ kind: 'reserve' })}>
                    Edit reserve
                  </Btn>
                )}
              </div>
              <p className="demo-note">Planner-only roster and leave. HR system records are never changed.</p>
            </div>
          </Panel>
        </>
      )}
      {dialog?.kind === 'member' && <MemberDialog memberId={dialog.memberId} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'leave' && <LeaveDialog memberId={dialog.memberId} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'scenario' && <ScenarioDialog onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'reserve' && (
        <ValueDialog
          title="Edit support reserve"
          label="Reserve (%)"
          kind="set-reserve"
          numeric
          initial={String(ws.reserve)}
          hint="Applied to every engineer's daily hours before scheduling."
          onClose={() => setDialog(undefined)}
        />
      )}
    </>
  );
}
