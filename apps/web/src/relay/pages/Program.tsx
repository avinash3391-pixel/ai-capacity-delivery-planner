import { useNavigate } from 'react-router';
import { useProgram } from '../RelayApp';
import { useRelayUi } from '../identity';
import { Bar, Btn, Heading, Icon, Info, Kpi, Panel, Pill, fmt, range } from '../ui';

export function ProgramOverviewPage() {
  const portfolio = useProgram();
  const navigate = useNavigate();
  const setProgramTeamId = useRelayUi((state) => state.setProgramTeamId);
  const { sprint, totals } = portfolio;
  const spare = [...portfolio.teams].filter((team) => !team.incomplete).sort((a, b) => b.unreserved - a.unreserved)[0];
  const constrained = portfolio.skillBalance
    .filter((entry) => entry.requested > entry.supply)
    .sort((a, b) => b.requested - b.supply - (a.requested - a.supply))[0];
  const risks = portfolio.teams
    .flatMap((team) => [
      ...team.atRisk.map((item) => ({
        team: team.name,
        kind: 'At risk' as const,
        title: item.title,
        detail: `${item.id} · forecast ${fmt(item.forecast)} vs target ${fmt(item.target)}`
      })),
      ...team.blocked.map((item) => ({
        team: team.name,
        kind: 'Blocked' as const,
        title: item.title,
        detail: `${item.id}${item.blocker ? ` · ${item.blocker}` : ''}`
      })),
      ...team.issues.map((issue) => ({
        team: team.name,
        kind: 'Needs planning' as const,
        title: issue.id,
        detail: issue.reason
      }))
    ])
    .slice(0, 6);

  return (
    <>
      <Heading
        eyebrow="Program workspace"
        title="Engineering overview"
        sub={`${sprint.name} · ${range(sprint)} · Snapshot ${fmt(portfolio.asOf)} · ${totals.teams} teams · read-only`}
        actions={
          <>
            <Btn icon="layers" onClick={() => navigate('/exchange')}>
              Capacity exchange
            </Btn>
            <Btn kind="primary" icon="ai" onClick={() => navigate('/assistant')}>
              Ask program AI
            </Btn>
          </>
        }
      />

      <div className="kpis program-kpis">
        <Kpi
          label="Effective capacity"
          value={
            <>
              {totals.capacity}
              <span className="kpi-unit">h</span>
            </>
          }
          foot={`${sprint.name} after reserve and calendars`}
          icon="clock"
        />
        <Kpi
          label="Scheduled effort"
          value={
            <>
              {totals.scheduled}
              <span className="kpi-unit">h</span>
            </>
          }
          foot={`${totals.capacity ? Math.round((totals.scheduled / totals.capacity) * 100) : 0}% of effective capacity`}
          icon="layers"
        />
        <Kpi
          label="Unreserved bandwidth"
          value={
            <>
              {totals.unreserved}
              <span className="kpi-unit">h</span>
            </>
          }
          foot="A planning signal, not guaranteed loan capacity"
          icon="team"
        />
        <Kpi label="Engineering teams" value={totals.teams} foot={`${totals.engineers} engineers`} icon="layers" />
        <Kpi
          label="Total engineers"
          value={totals.engineers}
          foot="Home-team members · visiting capacity excluded"
          icon="team"
        />
        <Kpi
          label="Delivery health"
          value={<span className={`health ${totals.health === 'At risk' ? 'risk' : 'ok'}`}>{totals.health}</span>}
          foot={`${totals.atRiskRequirements} at risk · ${totals.blockedItems} blocked`}
          icon="chart"
        />
      </div>

      <div className="ai-banner program-insight">
        <div className="ai-icon">
          <Icon name="ai" size={23} />
        </div>
        <div>
          <h2>AI program insight</h2>
          <p>
            {spare
              ? `${spare.name} has the most visible unreserved capacity at ${spare.unreserved}h. `
              : 'No complete team plan currently shows unreserved capacity. '}
            {constrained
              ? `${constrained.skill} is the clearest skill constraint: ${constrained.requested - constrained.supply}h more requested than supplied. `
              : 'Current visible supply covers the listed skill requests. '}
            Review at-risk commitments and team calendars before proposing a loan.
          </p>
        </div>
        <Btn kind="ai" icon="arrow" onClick={() => navigate('/exchange')}>
          Review opportunities
        </Btn>
      </div>

      <div className="grid-2 program-grid">
        <Panel
          title="Team resource utilization"
          sub={`${sprint.name} · scheduled / effective capacity`}
          action={
            <span className="pill gray">
              <Icon name="lock" size={12} /> Read-only
            </span>
          }
        >
          <div className="panel-body program-teams">
            {portfolio.teams.map((team) => (
              <button
                className="program-team-row"
                type="button"
                key={team.id}
                onClick={() => setProgramTeamId(team.id)}
                aria-label={`Open ${team.name} read-only`}
              >
                <span className="program-team-name">
                  <span className="ex-team-mark" style={{ background: team.color }}>
                    {team.initials}
                  </span>
                  <span>
                    <strong>{team.name}</strong>
                    <small>{team.module}</small>
                  </span>
                </span>
                <span className="program-team-load">
                  <span>
                    <b>
                      {team.scheduled} / {team.capacity}h
                    </b>
                    <strong>{team.utilization}%</strong>
                  </span>
                  <Bar
                    value={team.utilization}
                    color={team.sprintGap || team.incomplete ? '#d69246' : team.color}
                    label={`${team.name} utilization`}
                  />
                  <small>
                    {team.unreserved}h unreserved · {team.engineers} engineer{team.engineers === 1 ? '' : 's'}
                  </small>
                </span>
                <span className="program-team-health">
                  <Pill>{team.health}</Pill>
                  <small>
                    {team.incomplete
                      ? 'Plan incomplete'
                      : team.sprintGap
                        ? `${team.sprintGap}h sprint gap`
                        : 'No sprint gap'}
                  </small>
                </span>
                <Icon name="chevron" size={14} />
              </button>
            ))}
          </div>
        </Panel>

        <Panel
          title="Program delivery risks"
          sub={`${totals.atRiskRequirements} at risk · ${totals.blockedItems} blocked · ${totals.sprintGap}h gap`}
          action={
            <Btn kind="ghost" icon="ai" onClick={() => navigate('/assistant')}>
              Analyze
            </Btn>
          }
        >
          <div className="panel-body risk-list program-risks">
            {risks.length ? (
              risks.map((risk, index) => (
                <div className="risk" key={`${risk.team}-${risk.kind}-${risk.detail}-${index}`}>
                  <span className={`risk-icon ${risk.kind === 'Blocked' ? 'risk-ai' : ''}`}>
                    <Icon name={risk.kind === 'Blocked' ? 'bug' : 'alert'} />
                  </span>
                  <div className="copy">
                    <h3>{risk.title}</h3>
                    <p className="small muted">{risk.detail}</p>
                  </div>
                  <Pill>{risk.team}</Pill>
                </div>
              ))
            ) : (
              <div className="empty compact-empty">
                <Icon name="check" size={22} />
                <strong>No current delivery risks</strong>
                <p>All represented commitments are on track for this sprint.</p>
              </div>
            )}
          </div>
        </Panel>
      </div>

      <div className="grid-2">
        <Panel title="Skill balance" sub="Unreserved supply compared with open resource requests">
          <div className="panel-body program-skill-list">
            {portfolio.skillBalance.map((entry) => (
              <div className="program-skill-row" key={entry.skill}>
                <strong>{entry.skill}</strong>
                <span>
                  <b>{entry.supply}h</b> supply
                </span>
                <span>
                  <b>{entry.requested}h</b> requested
                </span>
                <Pill tone={entry.requested > entry.supply ? 'amber' : 'green'}>
                  {entry.requested > entry.supply ? `${entry.requested - entry.supply}h short` : 'Covered'}
                </Pill>
              </div>
            ))}
            <p className="demo-note">
              Skills overlap. A multi-skilled engineer can appear in several rows, so skill hours must not be added
              together.
            </p>
          </div>
        </Panel>

        <Panel
          title="Capacity exchange"
          sub={`${portfolio.openRequests.length} open requests · ${portfolio.activeLoans.length} active loans`}
          action={
            <Btn kind="ghost" icon="arrow" onClick={() => navigate('/exchange')}>
              View network
            </Btn>
          }
        >
          <div className="panel-body risk-list">
            {portfolio.openRequests.slice(0, 4).map((request) => {
              const team = portfolio.teams.find((entry) => entry.id === request.teamId);
              return (
                <div className="risk" key={request.id}>
                  <span className="risk-icon">
                    <Icon name="layers" />
                  </span>
                  <div className="copy">
                    <h3>
                      {team?.name ?? request.teamId} · {request.count - request.active} {request.skill}
                    </h3>
                    <p className="small muted">
                      S{request.from}
                      {request.to !== request.from ? `–S${request.to}` : ''} · {request.pct}% · {request.reason}
                    </p>
                  </div>
                  <Pill>{request.priority}</Pill>
                </div>
              );
            })}
            {!portfolio.openRequests.length && (
              <div className="empty compact-empty">
                <Icon name="check" size={22} />
                <strong>All current resource requests are covered</strong>
              </div>
            )}
            <p className="small muted scope-line">
              Program Managers can monitor and compare options. Only the owning team managers can request or approve a
              change.
              <Info text="The backend enforces this boundary even if a request is sent directly to the API." />
            </p>
          </div>
        </Panel>
      </div>
    </>
  );
}
