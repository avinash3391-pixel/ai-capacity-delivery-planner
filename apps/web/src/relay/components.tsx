import { useNavigate } from 'react-router';
import { useRelay } from './RelayApp';
import type { StoryStatus } from './types';
import { Bar, Btn, Info, Panel, Person, Pill, fmt, pct } from './ui';

export const STATUS_COLORS: Record<StoryStatus, string> = {
  Closed: '#238765',
  'In progress': '#5178dc',
  'In review': '#8764cf',
  Blocked: '#d48b36',
  'To do': '#a5afbf'
};
export const STATUSES = Object.keys(STATUS_COLORS) as StoryStatus[];

/** Jira execution for the selected sprint: published work only, with drafts called out separately. */
export function ExecutionSummary({ showLink = true }: { showLink?: boolean }) {
  const { view, sprint } = useRelay();
  const navigate = useNavigate();
  const per = view.perSprint[sprint.id];
  const p = per.progress;
  const carry = per.carryover.reduce((sum, row) => sum + row.carry, 0);
  return (
    <Panel
      title="Jira execution snapshot"
      sub={`${fmt(view.workspace.asOf)} · ${sprint.name} · Published Jira work only`}
      action={showLink ? <Btn kind="ghost" icon="arrow" onClick={() => navigate('/planning/progress')}>View Jira progress</Btn> : undefined}
    >
      <div className="execution-summary">
        <div className="execution-main">
          <strong>
            {p.closed}
            <span> / {p.total}</span>
          </strong>
          <p>
            Jira stories closed
            <Info text={`Counts only stories that already exist in Jira for ${sprint.name}. Draft stories created in planning are not in Jira until the plan is approved and published.`} />
          </p>
          <div className="status-stack" role="img" aria-label={STATUSES.map((status) => `${status} ${p.counts[status]}`).join(', ')}>
            {STATUSES.map((status) => (
              <i key={status} style={{ width: `${p.total ? (p.counts[status] / p.total) * 100 : 0}%`, background: STATUS_COLORS[status] }} />
            ))}
          </div>
          <div className="status-key">
            {STATUSES.map((status) => (
              <span key={status}>
                <i style={{ background: STATUS_COLORS[status] }} />
                {status} {p.counts[status]}
              </span>
            ))}
          </div>
          {p.draftsInSprint > 0 && (
            <p className="draft-note">
              + {p.draftsInSprint} draft stor{p.draftsInSprint === 1 ? 'y' : 'ies'} planned for {sprint.name}, not yet published to Jira
            </p>
          )}
        </div>
        <div className="execution-number">
          <strong>{p.remaining}h</strong>
          <small>
            Jira remaining effort
            <Info text="Sum of the Jira remaining estimates of open published stories in this sprint. Logged hours do not reduce it automatically." />
          </small>
        </div>
        <div className="execution-number">
          <strong>{carry}h</strong>
          <small>
            Forecast carry-over
            <Info text="Remaining hours the schedule cannot fit before this sprint ends, given each owner's capacity, leave and dependencies." />
          </small>
        </div>
        <div className="execution-number">
          <strong>{p.counts.Blocked}</strong>
          <small>
            Blocked stories
            <Info text="Jira items in Blocked status. A blocker with an expected resolution date is scheduled after that date; without one it cannot be scheduled." />
          </small>
        </div>
      </div>
    </Panel>
  );
}

export function Workload() {
  const { view, sprint, member } = useRelay();
  const loads = view.schedule.utilization[sprint.id] ?? [];
  return (
    <div className="panel-body">
      {loads.map((load) => (
        <div className="progress-row" key={load.id}>
          <Person member={member(load.id)} />
          <Bar value={pct(load.used, load.cap)} color={load.used >= load.cap ? '#d8a153' : '#5c7ee5'} label={`${member(load.id)?.name ?? load.id} scheduled`} />
          <div className="num">
            {load.used} / {load.cap}h
          </div>
        </div>
      ))}
      <div className="workload-legend">
        <span>
          <i className="legend-dot" style={{ background: '#5c7ee5' }} />
          Scheduled work
        </span>
        <span>
          <i className="legend-dot" style={{ background: '#ecf0f6' }} />
          Available capacity
        </span>
      </div>
    </div>
  );
}

export const driverText = (driver: { kind: string; storyId?: string; finish?: string; busyUntil?: string; sprintId?: number; readyOn?: string } | null) => {
  if (!driver) return '—';
  switch (driver.kind) {
    case 'dependency':
      return `Waits for ${driver.storyId} (done ${fmt(driver.finish)})`;
    case 'capacity':
      return `Owner fully booked until ${fmt(driver.busyUntil)}`;
    case 'blocker':
      return `Blocked until ${fmt(driver.readyOn)}`;
    case 'snapshot':
      return 'Starts from today (planning snapshot)';
    default:
      return `Starts with Sprint ${driver.sprintId}`;
  }
};

export { Pill };
