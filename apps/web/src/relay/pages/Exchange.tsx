import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useExchange, useExchangeCommand, useMatches } from '../hooks';
import { useIdentity, useRelayUi } from '../identity';
import type { ExchangeMatch, ExchangeRequest, ExchangeView } from '../types';
import {
  Bar,
  Btn,
  Dialog,
  Field,
  Heading,
  Icon,
  Info,
  Kpi,
  Loading,
  Masked,
  Panel,
  Pill,
  Tabs,
  errorMessage,
  fmt,
  pct,
  useToast
} from '../ui';

type Tab = 'market' | 'supply' | 'requests' | 'loans';
const TABS: [Tab, string][] = [
  ['market', 'Market overview'],
  ['supply', 'Talent availability'],
  ['requests', 'Resource requests'],
  ['loans', 'Approvals & loans']
];
const SKILLS = ['Backend', 'Frontend', 'Java', 'React', 'Mobile', 'API', 'SQL', 'QA', 'Node.js'];

const sum = <T,>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);

function useExchangeRun(version: number) {
  const command = useExchangeCommand();
  const toast = useToast();
  return {
    busy: command.isPending,
    run: async (input: Record<string, unknown> & { kind: string }) => {
      try {
        const result = await command.mutateAsync({ command: input, expectedVersion: version });
        toast(result.label);
        return true;
      } catch (error) {
        toast(errorMessage(error), 'error');
        return false;
      }
    }
  };
}

function TeamLabel({ ex, id }: { ex: ExchangeView; id: string | undefined }) {
  const team = ex.teams.find((entry) => entry.id === id);
  if (!team) return <span>{id}</span>;
  return (
    <span className="ex-team-label">
      <span className="ex-team-mark" style={{ background: team.color }}>
        {team.initials}
      </span>
      <span>
        <strong>{team.name}</strong>
        <small>{team.module}</small>
      </span>
    </span>
  );
}

const teamName = (ex: ExchangeView, id: string | undefined) =>
  ex.teams.find((team) => team.id === id)?.name ?? id ?? '—';
const sprintWindow = (request: { from: number; to: number; pct: number }) =>
  `S${request.from}${request.to !== request.from ? `–S${request.to}` : ''} · ${request.pct}%`;

function Market({ ex, go }: { ex: ExchangeView; go: (tab: Tab, requestId?: string) => void }) {
  const teams = ex.teams;
  const cap = sum(teams, (team) => team.metrics.cap);
  const used = sum(teams, (team) => team.metrics.used);
  const idle = sum(
    teams.filter((team) => !team.metrics.incomplete),
    (team) => team.metrics.idle
  );
  const gap = sum(teams, (team) => team.metrics.gap);
  const open = ex.requests.filter((request) => !request.cancelled && request.active < request.count);
  const active = ex.loans.filter(
    (loan) => loan.status === 'Active' && loan.from <= ex.sprintId && loan.to >= ex.sprintId
  );
  const idleTeams = teams.filter((team) => team.metrics.idle > 0 && !team.metrics.incomplete);
  const spare = [...teams].sort((a, b) => b.metrics.free - a.metrics.free)[0];
  return (
    <>
      <div className="kpis ex-kpis">
        <Kpi
          label="Unreserved capacity"
          value={`${cap - used}h`}
          foot="Across teams · not all lendable"
          icon="clock"
          tip={`Sum over all teams of effective capacity minus scheduled work in Sprint ${ex.sprintId}. It is a signal, not supply: much of it is a few spare hours spread across many people.`}
        />
        <Kpi
          label="Unallocated members"
          value={idle}
          foot="Teams with scoped & allocated plans"
          icon="team"
          tip="Engineers with capacity but zero scheduled hours this sprint. Teams whose plan is incomplete (requirements not broken down) are excluded, because their people may soon get work."
        />
        <Kpi
          label="Work missing sprint"
          value={`${gap}h`}
          foot="Estimated effort not fitting its sprint"
          icon="alert"
          tip="Hours of stories planned for a sprint that the schedule cannot finish inside it — the demand side of the exchange."
        />
        <Kpi
          label="Active requests"
          value={open.length}
          foot={`${active.length} approved loans in this sprint`}
          icon="layers"
          tip="Open resource requests not yet fully staffed. Every team can see them."
        />
      </div>
      <section className="ex-hero">
        <div className="ex-hero-text">
          <span className="ex-ai-label">
            <Icon name="ai" size={15} /> MATCHING INTELLIGENCE
          </span>
          <h2>Capacity exists. Put it where delivery needs it.</h2>
          <p>
            {idleTeams.length
              ? `${idleTeams.map((team) => `${team.name} has ${team.metrics.idle} unallocated engineer${team.metrics.idle === 1 ? '' : 's'}`).join('; ')} in Sprint ${ex.sprintId}. `
              : `No team has fully unallocated engineers in Sprint ${ex.sprintId}. `}
            {spare ? `${spare.name} has the most spare hours (${spare.metrics.free}h). ` : ''}Match scarce skills
            directly, or consolidate eligible draft work so one engineer becomes free to lend.
          </p>
          <div className="row">
            <Btn kind="primary" icon="ai" onClick={() => go('requests')}>
              Find resource matches
            </Btn>
            <Btn icon="team" onClick={() => go('supply')}>
              Explore available talent
            </Btn>
          </div>
        </div>
        <div className="ex-flow-art" aria-hidden="true">
          <div className="ex-node">
            <span className="ex-node-dot green" />
            <div>
              <strong>Supply</strong>
              <small>Idle & shareable</small>
            </div>
          </div>
          <div className="ex-flow-line">
            <Icon name="arrow" size={24} />
          </div>
          <div className="ex-match-art">
            <Icon name="ai" size={27} />
            <small>Match</small>
          </div>
          <div className="ex-flow-line">
            <Icon name="arrow" size={24} />
          </div>
          <div className="ex-node">
            <span className="ex-node-dot orange" />
            <div>
              <strong>Demand</strong>
              <small>Skills & duration</small>
            </div>
          </div>
        </div>
      </section>
      <div className="ex-grid">
        <Panel title="Capacity by team" sub={`Sprint ${ex.sprintId} · scheduled / effective hours`}>
          <div className="panel-body ex-team-rows">
            {teams.map((team) => (
              <div className="ex-team-row" key={team.id}>
                <TeamLabel ex={ex} id={team.id} />
                <div className="ex-team-bar">
                  <div className="ex-bar-label">
                    <span>
                      {team.metrics.used} / {team.metrics.cap}h
                    </span>
                    <strong>{pct(team.metrics.used, team.metrics.cap)}%</strong>
                  </div>
                  <Bar
                    value={pct(team.metrics.used, team.metrics.cap)}
                    color={team.metrics.gap ? '#d69246' : team.color}
                    label={`${team.name} utilisation`}
                  />
                  <small>
                    {team.metrics.free}h unreserved · {team.metrics.idle} unallocated
                  </small>
                </div>
                <div className="ex-gap">
                  {team.metrics.incomplete ? (
                    <strong className="ex-warn">Plan incomplete</strong>
                  ) : team.metrics.gap ? (
                    <strong className="ex-warn">{team.metrics.gap}h gap</strong>
                  ) : (
                    <span className="ex-ok">No sprint gap</span>
                  )}
                </div>
              </div>
            ))}
            <div className="demo-note">
              Unreserved capacity is a planning signal, not guaranteed supply. Teams with unplanned scope are protected:
              matches never lend people a team still needs. Skill gaps and spare hours can coexist.
            </div>
          </div>
        </Panel>
        <Panel
          title="Demand signals"
          sub="Requests visible to every team"
          action={
            <Btn kind="ghost" icon="arrow" onClick={() => go('requests')}>
              View all
            </Btn>
          }
        >
          <div className="panel-body ex-demand-list">
            {open.map((request) => (
              <div className="ex-demand" key={request.id}>
                <div className="row">
                  <span className="tag">{request.skill}</span>
                  <Pill>{request.priority}</Pill>
                </div>
                <strong>
                  {teamName(ex, request.teamId)} · {request.count - request.active} {request.skill} engineer
                  {request.count - request.active === 1 ? '' : 's'}
                </strong>
                <small>
                  {sprintWindow(request)} · {request.hours - request.allocated}h requested
                </small>
                <p>{request.reason}</p>
                <Btn icon="arrow" onClick={() => go('requests', request.id)}>
                  Find matches
                </Btn>
              </div>
            ))}
            {!open.length && <p className="muted">All requests fulfilled.</p>}
          </div>
        </Panel>
      </div>
      <Panel title="Skill balance" sub="Planning signal, not an employee performance score">
        <div className="panel-body ex-skill-grid">
          {ex.skillBalance.map((entry) => {
            const top = Math.max(entry.supply, entry.requested, 1);
            return (
              <div className="ex-skill" key={entry.skill}>
                <strong>{entry.skill}</strong>
                <div className="row">
                  <div>
                    <small>
                      Unreserved{' '}
                      <Info text={`Spare hours this sprint of home-team engineers who list ${entry.skill}.`} />
                    </small>
                    <b>{entry.supply}h</b>
                  </div>
                  <div>
                    <small>
                      Requested <Info text={`Hours still needed this sprint by open ${entry.skill} requests.`} />
                    </small>
                    <b>{entry.requested}h</b>
                  </div>
                </div>
                <div className="ex-skill-lines">
                  <Bar value={(entry.supply / top) * 100} color="#32958a" label={`${entry.skill} unreserved`} />
                  <Bar value={(entry.requested / top) * 100} color="#d49a53" label={`${entry.skill} requested`} />
                </div>
                <small className={entry.requested > entry.supply ? 'ex-warn' : 'ex-ok'}>
                  {entry.requested > entry.supply
                    ? `Short by ${entry.requested - entry.supply}h`
                    : entry.requested
                      ? 'Demand can be covered'
                      : 'No open demand'}
                </small>
              </div>
            );
          })}
        </div>
        <div className="panel-body ex-note">
          Green: spare hours of engineers with the skill. Amber: hours requested. Skills overlap — a multi-skilled
          engineer appears under several skills, so never add skill totals together.
        </div>
      </Panel>
    </>
  );
}

function Supply({ ex, go }: { ex: ExchangeView; go: (tab: Tab) => void }) {
  const [team, setTeam] = useState('all');
  const [skill, setSkill] = useState('all');
  const [onlyIdle, setOnlyIdle] = useState(false);
  const rows = ex.teams
    .filter((entry) => team === 'all' || entry.id === team)
    .flatMap((entry) =>
      entry.people
        .filter((person) => !person.visiting)
        .map((person) => ({ ...person, incomplete: entry.metrics.incomplete }))
    )
    .filter(
      (person) =>
        (skill === 'all' || person.skills.includes(skill)) &&
        (!onlyIdle || (person.cap > 0 && person.used === 0 && !person.incomplete))
    );
  return (
    <>
      <div className="ex-banner">
        <span className="ai-icon">
          <Icon name="team" />
        </span>
        <div>
          <strong>Find the right skills, not just free hours.</strong>
          <p>
            Zero scheduled hours is a visibility signal, not a loan approval. Names from other teams stay anonymous
            until their manager approves a loan.
          </p>
        </div>
        <Btn kind="primary" icon="ai" onClick={() => go('requests')}>
          Match open requests
        </Btn>
      </div>
      <Panel
        title="Talent availability"
        sub={`${rows.length} members · Sprint ${ex.sprintId} · home-team profiles only`}
      >
        <div className="ex-filters">
          <label>
            Team
            <select value={team} onChange={(event) => setTeam(event.target.value)}>
              <option value="all">All teams</option>
              {ex.teams.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Skill
            <select value={skill} onChange={(event) => setSkill(event.target.value)}>
              <option value="all">All skills</option>
              {SKILLS.map((entry) => (
                <option key={entry}>{entry}</option>
              ))}
            </select>
          </label>
          <label className="ex-check">
            <input type="checkbox" checked={onlyIdle} onChange={(event) => setOnlyIdle(event.target.checked)} /> Only
            unallocated members
          </label>
          <Btn
            onClick={() => {
              setTeam('all');
              setSkill('all');
              setOnlyIdle(false);
            }}
          >
            Clear filters
          </Btn>
        </div>
        <div className="table-wrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th>Team member</th>
                <th>Home team</th>
                <th>Skill set</th>
                <th>Scheduled / effective</th>
                <th>Unreserved</th>
                <th>Availability signal</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((person) => {
                const lent = ex.loans.find(
                  (loan) =>
                    loan.status === 'Active' &&
                    loan.personId === person.id &&
                    loan.from <= ex.sprintId &&
                    loan.to >= ex.sprintId
                );
                return (
                  <tr key={person.id}>
                    <td>
                      <Masked person={person} />
                    </td>
                    <td>{teamName(ex, person.teamId)}</td>
                    <td>
                      <div className="tags">
                        {person.skills.map((entry) => (
                          <span className="tag" key={entry}>
                            {entry}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="ex-table-bar">
                        <strong>
                          {person.used} / {person.cap}h
                        </strong>
                        <Bar
                          value={pct(person.used, person.cap)}
                          color={person.used ? '#6383d9' : '#2d9b87'}
                          label={`${person.label} utilisation`}
                        />
                      </div>
                    </td>
                    <td>
                      <strong>{person.free}h</strong>
                    </td>
                    <td>
                      {lent ? (
                        <Pill tone="purple">Lent to {teamName(ex, lent.recipientTeamId)}</Pill>
                      ) : !person.cap ? (
                        <Pill tone="gray">Unavailable</Pill>
                      ) : person.incomplete ? (
                        <Pill tone="amber">Plan incomplete</Pill>
                      ) : !person.used ? (
                        <Pill tone="green">Unallocated</Pill>
                      ) : person.cap > person.used ? (
                        <Pill tone="blue">Partial bandwidth</Pill>
                      ) : (
                        <Pill tone="gray">Fully allocated</Pill>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!rows.length && (
                <tr>
                  <td colSpan={6}>No matching profiles.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

function MatchPreview({
  ex,
  request,
  match,
  onClose,
  onPropose,
  busy
}: {
  ex: ExchangeView;
  request: ExchangeRequest;
  match: ExchangeMatch;
  onClose: () => void;
  onPropose?: () => void;
  busy: boolean;
}) {
  const rows = [
    ...match.donorForecasts.before.map((before) => ({
      team: match.donorTeamId,
      before,
      after: match.donorForecasts.after.find((entry) => entry.id === before.id)
    })),
    ...match.recipientForecasts.before.map((before) => ({
      team: request.teamId,
      before,
      after: match.recipientForecasts.after.find((entry) => entry.id === before.id)
    }))
  ].filter((row) => row.before.end || row.after?.end);
  return (
    <Dialog
      title="Preview cross-team loan"
      wide
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Close</Btn>
          {onPropose && (
            <Btn kind="primary" icon="check" disabled={busy} onClick={onPropose}>
              Request loan
            </Btn>
          )}
        </>
      }
    >
      <div className="ex-preview-intro">
        <Masked person={match.person} />
        <div>
          <span className="small muted">
            {teamName(ex, match.donorTeamId)} → {teamName(ex, request.teamId)}
          </span>
          <strong>
            {sprintWindow(request)} · {match.hours} productive hours
          </strong>
        </div>
        <Pill tone="purple">{match.consolidate ? 'Consolidated match' : 'Direct match'}</Pill>
      </div>
      <div className="ex-preview-stats">
        <div>
          <small>Recipient skill gap</small>
          <strong>
            {match.beforeGap}h → {match.afterGap}h
          </strong>
          <span className="ex-ok">{match.beforeGap - match.afterGap}h recovered</span>
        </div>
        <div>
          <small>Loan scheduled</small>
          <strong>
            {match.utilized} / {match.hours}h
          </strong>
          <span>Hours the receiving plan would actually use</span>
        </div>
        <div>
          <small>Donor work moves</small>
          <strong>{match.moved.length}</strong>
          <span>{match.moved.length ? 'Draft work only' : 'No reassignment'}</span>
        </div>
      </div>
      <h3>Capacity transfer by sprint</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Sprint</th>
              <th>Donor capacity</th>
              <th>Recipient capacity</th>
              <th>Donor utilisation</th>
            </tr>
          </thead>
          <tbody>
            {match.transfer.map((row) => (
              <tr key={row.sprintId}>
                <td>S{row.sprintId}</td>
                <td>
                  {row.donorCap[0]} → {row.donorCap[1]}h
                </td>
                <td>
                  {row.recipientCap[0]} → {row.recipientCap[1]}h
                </td>
                <td>
                  {row.donorUtil[0]}% → {row.donorUtil[1]}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Delivery forecast impact</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Commitment</th>
              <th>Before</th>
              <th>After</th>
              <th>Feasibility</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.team}-${row.before.id}`}>
                <td>
                  {teamName(ex, row.team)} · {row.before.id}
                </td>
                <td>{fmt(row.before.end)}</td>
                <td>{fmt(row.after?.end)}</td>
                <td>
                  <Pill>{row.after?.status ?? row.before.status}</Pill>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {match.moved.length > 0 && (
        <>
          <h3>Redistribute draft work ({sum(match.moved, (move) => move.hours)}h)</h3>
          <p className="section-note">
            Frees this engineer by giving eligible, not-started draft work to qualified peers. Published and in-progress
            Jira ownership is never moved.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Work item</th>
                  <th>Sprint</th>
                  <th>Moves to</th>
                  <th>Effort</th>
                </tr>
              </thead>
              <tbody>
                {match.moved.map((move) => (
                  <tr key={move.id}>
                    <td>
                      {move.id}
                      <small className="muted block">{move.title}</small>
                    </td>
                    <td>S{move.sprintId}</td>
                    <td>{move.to}</td>
                    <td>{move.hours}h</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="callout">
        <Icon name="shield" size={18} />{' '}
        <span>
          Daily capacity is transferred, never duplicated. Donor commitments and target dates stay protected. Nothing
          changes until both managers approve.
        </span>
      </div>
    </Dialog>
  );
}

function NewRequestDialog({ ex, onClose }: { ex: ExchangeView; onClose: () => void }) {
  const { teamId } = useIdentity();
  const { run, busy } = useExchangeRun(ex.version);
  const mine = ex.teams.filter((team) => team.canManage);
  const [form, setForm] = useState({
    teamId: mine.find((team) => team.id === teamId)?.id ?? mine[0]?.id ?? '',
    skill: 'Backend',
    count: 1,
    pct: 100 as 50 | 100,
    from: ex.sprints[1]?.id ?? ex.sprintId,
    to: ex.sprints[ex.sprints.length - 1]?.id ?? ex.sprintId,
    priority: 'P1' as 'P1' | 'P2' | 'P3',
    reason: ''
  });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = async () => {
    if (await run({ kind: 'create-request', ...form, to: Math.max(form.from, form.to) })) onClose();
  };
  return (
    <Dialog
      title="Post a resource request"
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn
            kind="primary"
            icon="plus"
            disabled={busy || !form.teamId || form.reason.trim().length < 5}
            onClick={() => void save()}
          >
            Post request
          </Btn>
        </>
      }
    >
      <p className="muted small">
        Describe the skill, how long you need it and the share of a standard productive day. Every team will see the
        request.
      </p>
      {!mine.length && (
        <div className="callout callout-error">
          Only a team manager can post a request. Switch identity to a manager.
        </div>
      )}
      <div className="form-grid">
        <Field label="Requesting team">
          <select value={form.teamId} onChange={(event) => set('teamId', event.target.value)}>
            {mine.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Required skill">
          <select value={form.skill} onChange={(event) => set('skill', event.target.value)}>
            {SKILLS.map((skill) => (
              <option key={skill}>{skill}</option>
            ))}
          </select>
        </Field>
        <Field label="Number of engineers">
          <input
            type="number"
            min={1}
            max={5}
            value={form.count}
            onChange={(event) => set('count', Math.max(1, Math.min(5, Number(event.target.value) || 1)))}
          />
        </Field>
        <Field label="Allocation">
          <select value={form.pct} onChange={(event) => set('pct', Number(event.target.value) === 50 ? 50 : 100)}>
            <option value={100}>100% · 6 productive h/day</option>
            <option value={50}>50% · 3 productive h/day</option>
          </select>
        </Field>
        <Field label="From sprint">
          <select value={form.from} onChange={(event) => set('from', Number(event.target.value))}>
            {ex.sprints.map((sprint) => (
              <option key={sprint.id} value={sprint.id}>
                {sprint.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Through sprint">
          <select value={form.to} onChange={(event) => set('to', Number(event.target.value))}>
            {ex.sprints
              .filter((sprint) => sprint.id >= form.from)
              .map((sprint) => (
                <option key={sprint.id} value={sprint.id}>
                  {sprint.name}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Priority">
          <select value={form.priority} onChange={(event) => set('priority', event.target.value as 'P1' | 'P2' | 'P3')}>
            <option>P1</option>
            <option>P2</option>
            <option>P3</option>
          </select>
        </Field>
        <Field label="Business reason" full>
          <textarea
            value={form.reason}
            placeholder="What delivery scope needs this skill?"
            onChange={(event) => set('reason', event.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function Requests({
  ex,
  selected,
  select,
  go
}: {
  ex: ExchangeView;
  selected?: string;
  select: (id: string) => void;
  go: (tab: Tab) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [preview, setPreview] = useState<ExchangeMatch>();
  const { run, busy } = useExchangeRun(ex.version);
  const requests = ex.requests.filter((request) => !request.cancelled);
  const request = requests.find((entry) => entry.id === selected) ?? requests[0];
  const open = Boolean(request && request.active + request.pending < request.count);
  const matches = useMatches(open ? request?.id : undefined);
  const held = (personId: string) =>
    ex.proposals.some(
      (proposal) => proposal.personId === personId && ['Requested', 'Donor approved'].includes(proposal.status)
    );
  const propose = async (match: ExchangeMatch) => {
    if (!request) return;
    if (
      await run({
        kind: 'propose',
        requestId: request.id,
        donorTeamId: match.donorTeamId,
        personId: match.personId,
        consolidate: match.consolidate
      })
    ) {
      setPreview(undefined);
      go('loans');
    }
  };
  return (
    <div className="ex-request-layout">
      <section className="panel ex-request-list">
        <div className="panel-head">
          <div>
            <h2>Resource requests</h2>
            <p className="section-note">Shared across the engineering network</p>
          </div>
          <Btn icon="plus" onClick={() => setCreating(true)}>
            New
          </Btn>
        </div>
        <div className="ex-request-items">
          {requests.map((entry) => (
            <button
              type="button"
              key={entry.id}
              className={`ex-request-item ${request?.id === entry.id ? 'selected' : ''}`}
              onClick={() => select(entry.id)}
            >
              <div className="row">
                <span className="small muted">{entry.id}</span>
                <Pill>{entry.status}</Pill>
              </div>
              <strong>
                {entry.count} × {entry.skill} engineer{entry.count > 1 ? 's' : ''}
              </strong>
              <span>
                {teamName(ex, entry.teamId)} · {sprintWindow(entry)}
              </span>
              <small>
                {entry.active}/{entry.count} filled · {entry.allocated} / {entry.hours}h
              </small>
            </button>
          ))}
          {!requests.length && <p className="muted">No open requests.</p>}
        </div>
      </section>
      {request ? (
        <div className="ex-request-detail">
          <section className="panel">
            <div className="panel-head">
              <div>
                <div className="row row-start">
                  <Pill>{request.priority}</Pill>
                  <span className="small muted">{request.id}</span>
                  <Pill>{request.status}</Pill>
                </div>
                <h2 className="request-title">
                  {request.count} × {request.skill} engineer{request.count > 1 ? 's' : ''}
                </h2>
                <p className="section-note">Requested by Team {teamName(ex, request.teamId)}</p>
              </div>
              {request.canManage && !request.active && !request.pending && (
                <Btn
                  kind="danger"
                  disabled={busy}
                  onClick={() => void run({ kind: 'withdraw-request', requestId: request.id })}
                >
                  Withdraw
                </Btn>
              )}
            </div>
            <div className="panel-body">
              <p>{request.reason}</p>
              <div className="ex-detail-metrics">
                <div>
                  <small>Duration</small>
                  <strong>
                    S{request.from}–S{request.to}
                  </strong>
                </div>
                <div>
                  <small>Allocation</small>
                  <strong>{request.pct}%</strong>
                </div>
                <div>
                  <small>Capacity requested</small>
                  <strong>{request.hours}h</strong>
                </div>
                <div>
                  <small>Confirmed</small>
                  <strong>{request.allocated}h</strong>
                </div>
              </div>
              <Bar value={pct(request.allocated, request.hours)} color="#319482" label="Request fulfilment" />
              <p className="section-note">
                {request.pending} pending approval · {request.active} of {request.count} slots confirmed
              </p>
            </div>
          </section>
          <Panel
            title="Recommended matches"
            sub="Validated against both teams' schedules, not just aggregate bandwidth"
          >
            <div className="panel-body">
              {!open ? (
                <div className="ex-empty">
                  <Icon name="shield" size={30} />
                  <strong>{request.active >= request.count ? 'Request fulfilled' : 'Awaiting approvals'}</strong>
                  <p>
                    {request.pending
                      ? 'Review the pending loan in Approvals & loans.'
                      : 'The confirmed capacity is included in the receiving team’s schedule.'}
                  </p>
                  <Btn onClick={() => go('loans')}>View approvals & loans</Btn>
                </div>
              ) : matches.isLoading ? (
                <Loading label="Validating candidates against both schedules…" />
              ) : matches.error ? (
                <div className="callout callout-error">{errorMessage(matches.error)}</div>
              ) : matches.data?.length ? (
                matches.data.map((match, index) => (
                  <div className="ex-match-card" key={`${match.donorTeamId}-${match.personId}-${match.consolidate}`}>
                    <div className="row">
                      <div className="row row-start">
                        <Masked person={match.person} />
                        <div className="ex-match-team">
                          {teamName(ex, match.donorTeamId)}
                          <small>{match.consolidate ? 'Workload consolidation' : 'Direct capacity match'}</small>
                        </div>
                      </div>
                      {index === 0 && <Pill tone="green">Recommended</Pill>}
                    </div>
                    <div className="ex-match-numbers">
                      <div>
                        <small>Capacity offered</small>
                        <strong>{match.hours}h</strong>
                      </div>
                      <div>
                        <small>Recipient gap</small>
                        <strong>
                          {match.beforeGap} → {match.afterGap}h
                        </strong>
                      </div>
                      <div>
                        <small>Draft moves</small>
                        <strong>{match.moved.length}</strong>
                      </div>
                    </div>
                    <div className="row">
                      <span className="small ex-ok">
                        <Icon name="shield" size={14} /> Donor commitments protected
                      </span>
                      {held(match.personId) ? (
                        <Btn icon="arrow" onClick={() => go('loans')}>
                          Review pending approvals
                        </Btn>
                      ) : (
                        <Btn icon="arrow" onClick={() => setPreview(match)}>
                          Preview match
                        </Btn>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <div className="ex-empty">
                  <Icon name="shield" size={30} />
                  <strong>No safe match found</strong>
                  <p>
                    Try a smaller allocation or a different sprint window. A match is never forced if it risks donor
                    commitments.
                  </p>
                </div>
              )}
            </div>
          </Panel>
        </div>
      ) : (
        <div className="panel panel-body">Post a request to get started.</div>
      )}
      {preview && request && (
        <MatchPreview
          ex={ex}
          request={request}
          match={preview}
          busy={busy}
          onClose={() => setPreview(undefined)}
          onPropose={request.canManage ? () => void propose(preview) : undefined}
        />
      )}
      {creating && <NewRequestDialog ex={ex} onClose={() => setCreating(false)} />}
    </div>
  );
}

function Loans({ ex, go }: { ex: ExchangeView; go: (tab: Tab) => void }) {
  const { run, busy } = useExchangeRun(ex.version);
  const [extendTo, setExtendTo] = useState<Record<string, number>>({});
  const pending = ex.proposals.filter((proposal) => ['Requested', 'Donor approved'].includes(proposal.status));
  const lastSprint = ex.sprints[ex.sprints.length - 1]?.id ?? ex.sprintId;
  return (
    <>
      <div className="ex-banner">
        <span className="ai-icon">
          <Icon name="shield" />
        </span>
        <div>
          <strong>Two-sided approval, one shared capacity ledger.</strong>
          <p>
            The lending manager approves first, then the receiving manager activates. A pending proposal holds the
            candidate but does not change capacity. The match is revalidated at activation.
          </p>
        </div>
      </div>
      <Panel
        title="Pending approvals"
        sub={`${pending.length} proposal${pending.length === 1 ? '' : 's'} waiting for action`}
      >
        <div className="panel-body">
          {pending.length ? (
            pending.map((proposal) => {
              const request = ex.requests.find((entry) => entry.id === proposal.requestId);
              const donorDone = proposal.status === 'Donor approved';
              return (
                <div className="ex-approval-card" key={proposal.id}>
                  <div className="row">
                    <div>
                      <span className="small muted">
                        {proposal.id} · {proposal.requestId}
                      </span>
                      <h3>
                        {proposal.person.label} · {request?.skill}
                      </h3>
                      <p className="section-note">
                        {teamName(ex, proposal.donorTeamId)} → {teamName(ex, request?.teamId)} ·{' '}
                        {request ? sprintWindow(request) : ''}
                      </p>
                    </div>
                    <Pill>{proposal.status}</Pill>
                  </div>
                  <div className="ex-approval-steps">
                    <span className="done">
                      <Icon name="check" size={14} /> Requested
                    </span>
                    <span className={donorDone ? 'done' : 'current'}>
                      <Icon name={donorDone ? 'check' : 'clock'} size={14} /> Lending manager approval
                    </span>
                    <span className={donorDone ? 'current' : ''}>
                      <Icon name="clock" size={14} /> Receiving manager activation
                    </span>
                  </div>
                  <div className="row">
                    <span className="small muted">{proposal.timeline[proposal.timeline.length - 1]?.text}</span>
                    <div className="row">
                      {proposal.canCancel && (
                        <Btn disabled={busy} onClick={() => void run({ kind: 'cancel', proposalId: proposal.id })}>
                          Cancel
                        </Btn>
                      )}
                      {proposal.canApproveDonor && (
                        <>
                          <Btn
                            kind="danger"
                            disabled={busy}
                            onClick={() => void run({ kind: 'decline', proposalId: proposal.id })}
                          >
                            Decline
                          </Btn>
                          <Btn
                            kind="primary"
                            icon="check"
                            disabled={busy}
                            onClick={() => void run({ kind: 'approve-donor', proposalId: proposal.id })}
                          >
                            Approve as lending manager
                          </Btn>
                        </>
                      )}
                      {proposal.canActivate && (
                        <Btn
                          kind="primary"
                          icon="check"
                          disabled={busy}
                          onClick={() => void run({ kind: 'activate', proposalId: proposal.id })}
                        >
                          Accept & activate
                        </Btn>
                      )}
                      {!proposal.canApproveDonor && !proposal.canActivate && (
                        <span className="small muted">
                          Waiting for {donorDone ? teamName(ex, request?.teamId) : teamName(ex, proposal.donorTeamId)}{' '}
                          manager
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="ex-empty">
              <Icon name="check" size={26} />
              <strong>No pending approvals</strong>
              <p>Find a match from the request board to start a loan.</p>
              <Btn onClick={() => go('requests')}>Browse requests</Btn>
            </div>
          )}
        </div>
      </Panel>
      <div className="spacer-v" />
      <Panel title="Confirmed loans" sub={`${ex.loans.length} loan${ex.loans.length === 1 ? '' : 's'}`}>
        <div className="panel-body">
          {ex.loans.length ? (
            ex.loans.map((loan) => {
              const next = Math.min(lastSprint, extendTo[loan.id] ?? loan.to + 1);
              return (
                <div className="ex-loan-card" key={loan.id}>
                  <div className="row">
                    <Masked person={loan.person} />
                    <Pill tone={loan.status === 'Active' ? 'green' : 'gray'}>
                      {loan.status === 'Active' ? 'Confirmed' : `Returned ${fmt(loan.returnedOn)}`}
                    </Pill>
                  </div>
                  <div className="ex-loan-route">
                    <TeamLabel ex={ex} id={loan.donorTeamId} />
                    <Icon name="arrow" size={20} />
                    <TeamLabel ex={ex} id={loan.recipientTeamId} />
                  </div>
                  <div className="ex-match-numbers">
                    <div>
                      <small>Capacity transferred</small>
                      <strong>{loan.hours}h</strong>
                    </div>
                    <div>
                      <small>Allocation</small>
                      <strong>{loan.pct}%</strong>
                    </div>
                    <div>
                      <small>Window</small>
                      <strong>
                        S{loan.from}–S{loan.to}
                      </strong>
                    </div>
                  </div>
                  <p className="section-note">
                    {loan.status === 'Active' ? `Returns automatically after Sprint ${loan.to}. ` : ''}
                    {loan.moved.length} approved donor draft moves.
                  </p>
                  {loan.status === 'Active' && (loan.canReturn || loan.canExtend) && (
                    <div className="row row-start">
                      {loan.canReturn && (
                        <Btn disabled={busy} onClick={() => void run({ kind: 'return-loan', loanId: loan.id })}>
                          Return early
                        </Btn>
                      )}
                      {loan.canExtend && loan.to < lastSprint && (
                        <>
                          <select
                            className="inline-select"
                            aria-label={`Extend ${loan.id} to sprint`}
                            value={next}
                            onChange={(event) =>
                              setExtendTo((current) => ({ ...current, [loan.id]: Number(event.target.value) }))
                            }
                          >
                            {ex.sprints
                              .filter((sprint) => sprint.id > loan.to)
                              .map((sprint) => (
                                <option key={sprint.id} value={sprint.id}>
                                  {sprint.name}
                                </option>
                              ))}
                          </select>
                          <Btn
                            icon="calendar"
                            disabled={busy}
                            onClick={() => void run({ kind: 'extend-loan', loanId: loan.id, toSprint: next })}
                          >
                            Extend loan
                          </Btn>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <div className="ex-empty">
              <Icon name="team" size={28} />
              <strong>No confirmed loans yet</strong>
              <p>
                Approved capacity is deducted from the home team and added to the borrowing team for the loan window.
              </p>
            </div>
          )}
        </div>
      </Panel>
      <div className="spacer-v" />
      <Panel title="Decision history" sub="Every proposal, including cancelled and declined ones">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Proposal</th>
                <th>From</th>
                <th>To</th>
                <th>Status</th>
                <th>Last event</th>
              </tr>
            </thead>
            <tbody>
              {ex.proposals.map((proposal) => (
                <tr key={proposal.id}>
                  <td>{proposal.id}</td>
                  <td>{teamName(ex, proposal.donorTeamId)}</td>
                  <td>
                    {teamName(
                      ex,
                      proposal.recipientTeamId ?? ex.requests.find((entry) => entry.id === proposal.requestId)?.teamId
                    )}
                  </td>
                  <td>
                    <Pill>{proposal.status}</Pill>
                  </td>
                  <td className="small muted">
                    {proposal.timeline[proposal.timeline.length - 1]?.actor} ·{' '}
                    {proposal.timeline[proposal.timeline.length - 1]?.text}
                  </td>
                </tr>
              ))}
              {!ex.proposals.length && (
                <tr>
                  <td colSpan={5}>No decisions recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

export function ExchangePage() {
  const navigate = useNavigate();
  const params = useParams();
  const { exchangeSprint, setExchangeSprint } = useRelayUi();
  const exchange = useExchange(exchangeSprint);
  const [requestId, setRequestId] = useState<string>();
  const tab: Tab = TABS.some(([id]) => id === params.tab) ? (params.tab as Tab) : 'market';
  const go = (next: Tab, id?: string) => {
    if (id) setRequestId(id);
    navigate(`/exchange/${next}`);
  };
  const ex = exchange.data;
  const canRequest = Boolean(ex?.teams.some((team) => team.canManage));
  return (
    <>
      <Heading
        eyebrow="Engineering network"
        title="Capacity exchange"
        sub={
          canRequest
            ? 'See idle skills across teams, post what you need, and lend people safely with two-manager approval.'
            : 'Monitor idle skills, open requests and approved loans across teams. Read-only access.'
        }
        actions={
          <>
            {ex && (
              <select
                aria-label="Exchange sprint"
                value={exchangeSprint}
                onChange={(event) => setExchangeSprint(Number(event.target.value))}
              >
                {ex.sprints.map((sprint) => (
                  <option key={sprint.id} value={sprint.id}>
                    {sprint.name}
                  </option>
                ))}
              </select>
            )}
            {canRequest && (
              <Btn kind="primary" icon="plus" onClick={() => go('requests')}>
                Request a skill
              </Btn>
            )}
          </>
        }
      />
      <Tabs items={TABS} current={tab} onChange={(next) => go(next)} />
      {exchange.error ? (
        <div className="callout callout-error">{errorMessage(exchange.error)}</div>
      ) : !ex ? (
        <Loading />
      ) : tab === 'market' ? (
        <Market ex={ex} go={go} />
      ) : tab === 'supply' ? (
        <Supply ex={ex} go={go} />
      ) : tab === 'requests' ? (
        <Requests ex={ex} selected={requestId} select={setRequestId} go={go} />
      ) : (
        <Loans ex={ex} go={go} />
      )}
    </>
  );
}
