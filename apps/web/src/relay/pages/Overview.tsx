import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ExecutionSummary, Workload } from '../components';
import { ScenarioDialog, ValueDialog } from '../dialogs';
import { useRelay } from '../RelayApp';
import { Btn, Heading, Icon, Info, Kpi, Panel, Pill, fmt, range } from '../ui';

export function OverviewPage() {
  const { view, sprint } = useRelay();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'scenario' | 'goal'>();
  const ws = view.workspace;
  const per = view.perSprint[sprint.id];
  const forecasts = view.schedule.forecasts;
  const risk = forecasts.filter((forecast) => forecast.status === 'At risk');
  const unplanned = forecasts.filter(
    (forecast) => forecast.status === 'Not planned' || forecast.status === 'Needs planning'
  );
  const active = forecasts.filter((forecast) => forecast.count > 0).length;
  const health = risk.length ? 'At risk' : view.schedule.issues.length ? 'Needs planning' : 'Feasible';
  const notBrokenDown = forecasts.find((forecast) => forecast.status === 'Not planned');
  const needsAllocation = forecasts.find((forecast) => forecast.status === 'Needs planning');
  const insight = notBrokenDown
    ? {
        text: `${notBrokenDown.id} is ready for engineering breakdown. Generate stories, estimates and a capacity-aware plan.`,
        label: 'Analyze requirement',
        go: `/planning/backlog?requirement=${notBrokenDown.id}`
      }
    : needsAllocation
      ? {
          text: `${needsAllocation.id} has draft stories waiting for allocation. Build a plan across the upcoming sprints.`,
          label: 'Build sprint plan',
          go: '/planning/board'
        }
      : risk.length
        ? {
            text: `${risk.length} requirement${risk.length === 1 ? '' : 's'} may miss the target. Compare recovery options before committing.`,
            label: 'Explore recovery',
            go: '/planning/forecast'
          }
        : {
            text: `The plan fits the modelled constraints. ${ws.stage === 'Published' ? 'It has been published to Jira.' : 'Review and approve the proposed allocations.'}`,
            label: 'Review forecast',
            go: '/planning/forecast'
          };
  const scope = per.scope;
  return (
    <>
      <Heading
        eyebrow="Planning workspace"
        title="Sprint overview"
        sub={`${sprint.name} · ${range(sprint)} · Snapshot ${fmt(ws.asOf)} · ${ws.members.filter((member) => !member.loanOnly).length} team members`}
        actions={
          <>
            <Btn icon="layers" onClick={() => navigate('/exchange')}>
              Capacity exchange
            </Btn>
            <Btn icon="plan" onClick={() => navigate('/planning/board')}>
              View sprint plan
            </Btn>
            <Btn kind="primary" icon="ai" onClick={() => navigate(view.canManage ? insight.go : '/assistant')}>
              {view.canManage ? 'Plan with AI' : 'Ask AI'}
            </Btn>
          </>
        }
      />
      <div className="kpis">
        <Kpi
          label="Remaining capacity"
          value={
            <>
              {per.totals.cap}
              <span className="kpi-unit">h</span>
            </>
          }
          foot={`${ws.reserve}% reserve · working days from the snapshot`}
          icon="clock"
          tip={`Hours the team can still work in ${sprint.name} from ${fmt(ws.asOf)}: working days × daily hours, minus leave and the ${ws.reserve}% support/meeting reserve.`}
        />
        <Kpi
          label="Scheduled effort"
          value={
            <>
              {per.totals.used}
              <span className="kpi-unit">h</span>
            </>
          }
          foot={`${per.totals.cap ? Math.round((per.totals.used / per.totals.cap) * 100) : 0}% of effective capacity`}
          icon="layers"
          tip={`Story hours the scheduler has placed in ${sprint.name} across every requirement: published Jira work plus allocated drafts.`}
        />
        <Kpi
          label="Unreserved bandwidth"
          value={
            <>
              {per.totals.cap - per.totals.used}
              <span className="kpi-unit">h</span>
            </>
          }
          foot="Shared across all requirements"
          icon="team"
          tip="Remaining capacity minus scheduled effort: hours no one is planned to use in this sprint. It is shared, not set aside for one requirement."
        />
        <Kpi
          label="Delivery health"
          value={<span className={`health ${risk.length ? 'risk' : 'ok'}`}>{health}</span>}
          foot={`${risk.length} at risk · ${active} active requirements`}
          icon="chart"
          tip="Feasible when every planned requirement is forecast to finish by its target. Active requirements are Aha! items that already have engineering stories."
        />
      </div>
      <div className="ai-banner">
        <div className="ai-icon">
          <Icon name="ai" size={23} />
        </div>
        <div>
          <h2>AI planning insight</h2>
          <p>{insight.text}</p>
        </div>
        <Btn kind="ai" icon="arrow" onClick={() => navigate(view.canManage ? insight.go : '/assistant')}>
          {view.canManage ? insight.label : 'Analyze in AI'}
        </Btn>
      </div>
      <ExecutionSummary />
      <div className="grid-2">
        <Panel
          title="Requirement delivery"
          sub="Forecast against requested target"
          action={
            <Btn kind="ghost" icon="arrow" onClick={() => navigate('/planning/forecast')}>
              View all
            </Btn>
          }
        >
          <div className="panel-body epic-list">
            {ws.requirements.map((req) => {
              const forecast = forecasts.find((entry) => entry.id === req.id);
              return (
                <div className="epic-mini" key={req.id}>
                  <div className="epic-mark" style={{ background: req.color }} />
                  <div className="copy">
                    <span className="micro muted">
                      {req.id} · {req.priority}
                    </span>
                    <h3>{req.title}</h3>
                    <span className="small muted">
                      {forecast?.count
                        ? `${forecast.closed}/${forecast.count} closed · ${forecast.remaining}h remaining`
                        : 'Ready for breakdown'}{' '}
                      · Target {fmt(req.target)}
                    </span>
                  </div>
                  <div className="right">
                    <Pill>{forecast?.status ?? 'Not planned'}</Pill>
                    <p className="section-note">{forecast?.end ? `Finish ${fmt(forecast.end)}` : 'Not scheduled'}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
        <Panel
          title="Team workload"
          sub={`${sprint.name} · scheduled work vs effective capacity`}
          action={
            <Btn kind="ghost" icon="arrow" onClick={() => navigate('/team')}>
              View team
            </Btn>
          }
        >
          <Workload />
        </Panel>
      </div>
      <div className="grid-2">
        <Panel title="Needs attention" sub="Prioritized planning actions">
          <div className="panel-body risk-list">
            {unplanned.map((forecast) => (
              <div className="risk" key={forecast.id}>
                <span className="risk-icon">
                  <Icon name="layers" />
                </span>
                <div className="copy">
                  <h3>{ws.requirements.find((req) => req.id === forecast.id)?.title}</h3>
                  <p className="small muted">
                    {forecast.status === 'Not planned'
                      ? 'Engineering breakdown not created'
                      : 'Draft stories need sprint allocation'}
                  </p>
                </div>
                <button
                  type="button"
                  className="link"
                  onClick={() => navigate(`/planning/backlog?requirement=${forecast.id}`)}
                >
                  Plan <Icon name="chevron" size={12} />
                </button>
              </div>
            ))}
            {risk.map((forecast) => (
              <div className="risk" key={forecast.id}>
                <span className="risk-icon">
                  <Icon name="alert" />
                </span>
                <div className="copy">
                  <h3>{ws.requirements.find((req) => req.id === forecast.id)?.title} may miss target</h3>
                  <p className="small muted">
                    Forecast {fmt(forecast.end)} · requested{' '}
                    {fmt(ws.requirements.find((req) => req.id === forecast.id)?.target)}
                  </p>
                </div>
                <button type="button" className="link" onClick={() => setDialog('scenario')}>
                  Review
                </button>
              </div>
            ))}
            {view.schedule.issues.map((issue) => (
              <div className="risk" key={issue.id}>
                <span className="risk-icon">
                  <Icon name="alert" />
                </span>
                <div className="copy">
                  <h3>{issue.id}</h3>
                  <p className="small muted">{issue.reason}</p>
                </div>
              </div>
            ))}
            <div className="risk">
              <span className="risk-icon risk-ai">
                <Icon name="ai" />
              </span>
              <div className="copy">
                <h3>Try a what-if scenario</h3>
                <p className="small muted">Simulate engineer leave and compare a recovery proposal</p>
              </div>
              <button type="button" className="link" onClick={() => setDialog('scenario')}>
                Simulate
              </button>
            </div>
          </div>
        </Panel>
        <Panel
          title="Sprint goal"
          sub="Manager-defined execution objective"
          action={
            view.canManage ? (
              <Btn kind="ghost" icon="edit" onClick={() => setDialog('goal')}>
                Edit goal
              </Btn>
            ) : undefined
          }
        >
          <div className="panel-body">
            <p className="goal-text">{ws.goal}</p>
            <div className="divider" />
            <div className="stat-strip">
              <div>
                <strong>{scope.stories}</strong>
                <small>
                  Stories in {sprint.name}
                  <Info
                    text={`Stories with work in ${sprint.name}: ${scope.inJira} already in Jira and ${scope.drafts} drafts not yet published. The whole release has ${ws.stories.length} stories.`}
                  />
                </small>
              </div>
              <div>
                <strong>{scope.requirementIds.length}</strong>
                <small>
                  Aha! requirements in sprint
                  <Info
                    text={`Requirements with work in ${sprint.name}: ${scope.requirementIds.join(', ') || 'none yet'}. The release has ${ws.requirements.length}. Choose the sprint each one targets in Sprint planning → Release roadmap.`}
                  />
                </small>
              </div>
              <div>
                <Pill>{ws.stage}</Pill>
                <small className="stage-label">
                  Plan state
                  <Info text="Draft: changes not yet approved. Approved: signed off by the manager. Published: written to Jira." />
                </small>
              </div>
            </div>
            <p className="small muted scope-line">
              {scope.inJira} in Jira · {scope.drafts} draft · release total {ws.stories.length} stories across{' '}
              {ws.requirements.length} requirements.{' '}
              <button type="button" className="link" onClick={() => navigate('/planning/roadmap')}>
                Plan requirements by sprint <Icon name="chevron" size={12} />
              </button>
            </p>
          </div>
        </Panel>
      </div>
      {dialog === 'scenario' && <ScenarioDialog onClose={() => setDialog(undefined)} />}
      {dialog === 'goal' && (
        <ValueDialog
          title="Edit sprint goal"
          label="Sprint goal"
          kind="set-goal"
          initial={ws.goal}
          onClose={() => setDialog(undefined)}
        />
      )}
    </>
  );
}
