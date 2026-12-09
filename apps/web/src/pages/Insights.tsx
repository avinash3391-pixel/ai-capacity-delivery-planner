import { type CSSProperties, useState } from 'react';
import {
  Badge,
  Button,
  Field,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Title2
} from '@fluentui/react-components';
import {
  BookOpen24Regular,
  Calendar24Regular,
  ChartMultiple24Regular,
  CheckmarkCircle24Regular,
  Clock24Regular,
  Database24Regular,
  Gauge24Regular,
  Search24Regular,
  ShieldError24Regular,
  Warning24Regular
} from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { Loadable, useApi, useTeamQuery } from '../hooks';
import { formatDate } from '../types';

const severityColor = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'informative' } as const;

type Severity = 'ALL' | 'HIGH' | 'MEDIUM' | 'LOW';

export function RisksPage() {
  const [filter, setFilter] = useState<Severity>('ALL');
  const query = useTeamQuery<{
    riskIndex: number;
    risks: { code: string; severity: 'HIGH' | 'MEDIUM' | 'LOW'; message: string }[];
  }>('risks');
  return (
    <section className="risks-page" aria-labelledby="risks-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Delivery controls</span>
          <Title2 as="h1" id="risks-title">
            Risks and alerts
          </Title2>
          <p>Severity-ranked evidence that can move the plan, dependencies or qualified capacity.</p>
        </div>
      </div>
      <Loadable query={query}>
        {(data) => {
          const counts = {
            HIGH: data.risks.filter((risk) => risk.severity === 'HIGH').length,
            MEDIUM: data.risks.filter((risk) => risk.severity === 'MEDIUM').length,
            LOW: data.risks.filter((risk) => risk.severity === 'LOW').length
          };
          const visible = filter === 'ALL' ? data.risks : data.risks.filter((risk) => risk.severity === filter);
          const gauge = { '--gauge-value': `${data.riskIndex}%` } as CSSProperties;
          return (
            <>
              <div className="risk-overview">
                <div className="risk-overview__gauge" style={gauge}>
                  <div>
                    <strong>{data.riskIndex}</strong>
                    <span>of 100</span>
                  </div>
                </div>
                <div className="risk-overview__story">
                  <span className="page-eyebrow">Planning risk index</span>
                  <h2>{counts.HIGH ? `${counts.HIGH} high-severity issues need a decision` : 'No high-severity blockers'}</h2>
                  <p>Planning risk index {data.riskIndex}/100 (deterministic, not a probability).</p>
                </div>
                <div className="risk-overview__counts">
                  <div>
                    <span>High</span>
                    <strong>{counts.HIGH}</strong>
                  </div>
                  <div>
                    <span>Medium</span>
                    <strong>{counts.MEDIUM}</strong>
                  </div>
                  <div>
                    <span>Low</span>
                    <strong>{counts.LOW}</strong>
                  </div>
                </div>
              </div>
              <div className="risk-toolbar" aria-label="Risk filters">
                {(['ALL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((severity) => (
                  <Button
                    key={severity}
                    appearance={filter === severity ? 'primary' : 'subtle'}
                    aria-pressed={filter === severity}
                    onClick={() => setFilter(severity)}
                  >
                    {severity === 'ALL' ? 'All risks' : severity.toLowerCase()}
                    <Badge appearance={filter === severity ? 'filled' : 'outline'}>
                      {severity === 'ALL' ? data.risks.length : counts[severity]}
                    </Badge>
                  </Button>
                ))}
              </div>
              <div className="risk-list">
                {visible.map((risk, index) => (
                  <article className={`risk-card risk-card--${risk.severity.toLowerCase()}`} key={`${risk.code}-${index}`}>
                    <div className="risk-card__marker">
                      {risk.severity === 'LOW' ? <ShieldError24Regular /> : <Warning24Regular />}
                    </div>
                    <div className="risk-card__body">
                      <div className="risk-card__meta">
                        <Badge color={severityColor[risk.severity]}>{risk.severity}</Badge>
                        <span>{risk.code.toLowerCase().replaceAll('_', ' ')}</span>
                      </div>
                      <p>{risk.message}</p>
                    </div>
                    <span className="risk-card__index">{String(index + 1).padStart(2, '0')}</span>
                  </article>
                ))}
              </div>
            </>
          );
        }}
      </Loadable>
    </section>
  );
}

export function ForecastPage() {
  const query = useTeamQuery<{
    status: string;
    p50?: string;
    p85?: string;
    calibration: string;
    historySampleSize: number;
    runs: number;
    backtest: { points: number; coverageP85: number };
  }>('forecast');
  const calibration = useTeamQuery<{ report: CalibrationSummary }>('calibration');
  return (
    <section className="forecast-page" aria-labelledby="forecast-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Estimate range</span>
          <Title2 as="h1" id="forecast-title">
            Forecast range
          </Title2>
          <p>Seeded completion scenarios with calibration kept visible alongside the range.</p>
        </div>
      </div>
      <Loadable query={query}>
        {(data) =>
          data.status === 'OK' ? (
            <>
              <div className="forecast-band">
                <div>
                  <span className="page-eyebrow">Typical completion</span>
                  <strong>{formatDate(data.p50)}</strong>
                  <small>P50 central scenario</small>
                </div>
                <div className="forecast-band__track" aria-hidden="true">
                  <span />
                  <i />
                </div>
                <div>
                  <span className="page-eyebrow">Cautious completion</span>
                  <strong>{formatDate(data.p85)}</strong>
                  <small>P85 range, not a probability</small>
                </div>
              </div>
              <div className="forecast-grid">
                <section className="panel" aria-labelledby="forecast-run-title">
                  <div className="panel-heading">
                    <div>
                      <span className="panel-eyebrow">Simulation evidence</span>
                      <h2 id="forecast-run-title">How the range was built</h2>
                    </div>
                    <ChartMultiple24Regular />
                  </div>
                  <p className="forecast-summary">
                    Typical completion {formatDate(data.p50)}; cautious completion {formatDate(data.p85)} ({data.runs}{' '}
                    simulation runs from {data.historySampleSize} completed items).
                  </p>
                  <div className="forecast-facts">
                    <div>
                      <Gauge24Regular />
                      <span>
                        <small>Simulation runs</small>
                        <strong>{data.runs}</strong>
                      </span>
                    </div>
                    <div>
                      <Calendar24Regular />
                      <span>
                        <small>Completed history</small>
                        <strong>{data.historySampleSize} items</strong>
                      </span>
                    </div>
                    <div>
                      <ShieldError24Regular />
                      <span>
                        <small>Backtest points</small>
                        <strong>{data.backtest.points}</strong>
                      </span>
                    </div>
                  </div>
                  <p className="forecast-caveat">
                    {data.calibration === 'BACKTESTED'
                      ? 'Backtested against past work.'
                      : `Not yet calibrated (${data.backtest.points} backtest points). Treat this as a range, not a probability.`}
                  </p>
                </section>
                <section className="panel forecast-calibration" aria-labelledby="forecast-calibration-title">
                  <div className="panel-heading">
                    <div>
                      <span className="panel-eyebrow">Observed accuracy</span>
                      <h2 id="forecast-calibration-title">Forecast accuracy so far</h2>
                    </div>
                  </div>
                  <Loadable query={calibration}>
                    {(calibrationData) => (
                      <>
                        <Badge appearance="tint" color={calibrationData.report.status === 'NO_OUTCOMES' ? 'informative' : 'brand'}>
                          {calibrationData.report.status.replaceAll('_', ' ').toLowerCase()}
                        </Badge>
                        <p>{accuracySentence(calibrationData.report)}</p>
                        <div className="calibration-progress">
                          <span>Predictions observed</span>
                          <strong>
                            {calibrationData.report.predictions} / {calibrationData.report.minimumPredictions}
                          </strong>
                        </div>
                      </>
                    )}
                  </Loadable>
                </section>
              </div>
            </>
          ) : (
            <div className="panel forecast-unavailable">
              <Warning24Regular />
              <p>
                No forecast range:{' '}
                {data.status === 'INSUFFICIENT_HISTORY'
                  ? 'not enough completed work with estimates and actuals.'
                  : 'the plan cannot be scheduled to completion.'}
              </p>
            </div>
          )
        }
      </Loadable>
    </section>
  );
}

interface CalibrationSummary {
  status: 'NO_OUTCOMES' | 'INSUFFICIENT_HISTORY' | 'WELL_CALIBRATED' | 'OPTIMISTIC' | 'PESSIMISTIC';
  predictions: number;
  minimumPredictions: number;
  meanAbsoluteErrorDays?: number;
  biasDays?: number;
  p85Coverage?: number;
}

export function accuracySentence(report: CalibrationSummary): string {
  if (report.status === 'NO_OUTCOMES') return 'No completed epics yet, so past forecasts cannot be checked.';
  const miss = `On average forecasts missed by ${report.meanAbsoluteErrorDays ?? 0} days`;
  const direction =
    (report.biasDays ?? 0) > 0
      ? ' (work finished later than forecast)'
      : (report.biasDays ?? 0) < 0
        ? ' (work finished earlier)'
        : '';
  if (report.status === 'INSUFFICIENT_HISTORY') {
    return `${report.predictions} past forecasts checked; at least ${report.minimumPredictions} are needed before judging accuracy. ${miss}${direction}.`;
  }
  const coverage =
    report.p85Coverage === undefined
      ? ''
      : ` ${Math.round(report.p85Coverage * 100)}% finished by their cautious date.`;
  const verdict = {
    WELL_CALIBRATED: 'Forecasts have matched delivery well.',
    OPTIMISTIC: 'Forecasts have been too early; allow extra time.',
    PESSIMISTIC: 'Forecasts have been conservative.'
  }[report.status];
  return `${verdict} Of ${report.predictions} past forecasts,${coverage} ${miss}${direction}.`;
}

export function KnowledgePage() {
  const api = useApi();
  const [query, setQuery] = useState('');
  const search = useQuery({
    queryKey: ['knowledge', query],
    enabled: query.trim().length >= 2,
    queryFn: () =>
      api.get<{ id: string; title: string; url?: string; snippet: string; source: string }[]>(
        `/v1/knowledge/search?q=${encodeURIComponent(query)}`
      )
  });
  const suggestions = ['release readiness', 'React Native', 'dependency policy'];
  return (
    <section className="knowledge-page" aria-labelledby="knowledge-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Permissioned knowledge</span>
          <Title2 as="h1" id="knowledge-title">
            Team knowledge
          </Title2>
          <p>Policies, ADRs and runbooks that the signed-in user is allowed to retrieve.</p>
        </div>
      </div>
      <section className="knowledge-search panel" aria-labelledby="knowledge-search-title">
        <div className="knowledge-search__icon" aria-hidden="true">
          <BookOpen24Regular />
        </div>
        <div className="knowledge-search__body">
          <h2 id="knowledge-search-title">Search the delivery context</h2>
          <Field label="Search policies, ADRs and runbooks you can access">
            <Input
              value={query}
              contentBefore={<Search24Regular />}
              placeholder="Try release readiness or React Native..."
              onChange={(_event, data) => setQuery(data.value)}
            />
          </Field>
          <div className="knowledge-suggestions" aria-label="Suggested searches">
            {suggestions.map((suggestion) => (
              <Button key={suggestion} appearance="subtle" size="small" onClick={() => setQuery(suggestion)}>
                {suggestion}
              </Button>
            ))}
          </div>
        </div>
      </section>

      {query.trim().length < 2 ? (
        <div className="knowledge-empty">
          <Search24Regular />
          <strong>Search starts after two characters.</strong>
          <span>Results keep their source and access scope visible.</span>
        </div>
      ) : search.isLoading ? (
        <div className="knowledge-empty">
          <Search24Regular />
          <strong>Searching permitted team documents...</strong>
        </div>
      ) : search.data?.length ? (
        <div className="knowledge-results" aria-live="polite">
          <div className="knowledge-results__summary">
            <span>{search.data.length} result{search.data.length === 1 ? '' : 's'}</span>
            <Badge appearance="outline">Access filtered</Badge>
          </div>
          {search.data.map((hit) => (
            <article className="knowledge-card" key={hit.id}>
              <div className="knowledge-card__icon">
                <BookOpen24Regular />
              </div>
              <div>
                <div className="knowledge-card__title">
                  <h2>{hit.url ? <a href={hit.url}>{hit.title}</a> : hit.title}</h2>
                  <Badge appearance="outline">{hit.source}</Badge>
                </div>
                <p>{hit.snippet}</p>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="knowledge-empty">
          <Search24Regular />
          <strong>No permitted documents matched that query.</strong>
          <span>Try a shorter policy or technology term.</span>
        </div>
      )}
    </section>
  );
}

export function DataHealthPage() {
  const query = useTeamQuery<{
    asOfDate?: string;
    dataSource?: string;
    sourceTimestamps: Record<string, string>;
    sourceHealth: Record<string, { status: string; message?: string }>;
  }>('data-health');
  const audit = useTeamQuery<{ actor: string; action: string; subject?: string; occurredAt: string }[]>('audit', {
    limit: '20'
  });
  return (
    <section className="health-page" aria-labelledby="health-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Platform evidence</span>
          <Title2 as="h1" id="health-title">
            Data health and audit
          </Title2>
          <p>Source freshness, connector state and recent planner actions in one place.</p>
        </div>
      </div>
      <Loadable query={query}>
        {(data) => (
          <>
            <div className="health-overview panel">
              <div className="health-overview__status">
                <CheckmarkCircle24Regular />
                <span>
                  <small>Planning dataset</small>
                  <strong>{data.dataSource ?? 'Current source'} ready</strong>
                </span>
              </div>
              <div className="health-overview__metric">
                <Clock24Regular />
                <span>
                  <small>As of</small>
                  <strong>{formatDate(data.asOfDate)}</strong>
                </span>
              </div>
              <div className="health-overview__metric">
                <Database24Regular />
                <span>
                  <small>Connected sources</small>
                  <strong>{Object.keys(data.sourceTimestamps).length}</strong>
                </span>
              </div>
            </div>
            <div className="source-grid" aria-label="Data source health">
              {Object.entries(data.sourceTimestamps).map(([source, at]) => {
                const health = data.sourceHealth[source];
                const healthy = !health || health.status.toLowerCase() === 'ok' || health.status.toLowerCase() === 'healthy';
                return (
                  <article className={`source-card ${healthy ? 'source-card--healthy' : 'source-card--warning'}`} key={source}>
                    <div className="source-card__top">
                      <span className="source-card__icon">
                        <Database24Regular />
                      </span>
                      <Badge appearance="tint" color={healthy ? 'success' : 'warning'}>
                        {health?.status.toLowerCase() ?? 'healthy'}
                      </Badge>
                    </div>
                    <h2>{source}</h2>
                    <p>{health?.message ?? 'Latest dataset available for planning.'}</p>
                    <div className="source-card__timestamp">
                      <Clock24Regular />
                      <span>Refreshed {new Date(at).toLocaleString()}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </Loadable>

      <section className="panel data-panel" aria-labelledby="audit-title">
        <div className="panel-heading">
          <div>
            <span className="panel-eyebrow">Control record</span>
            <h2 id="audit-title">Recent audit events</h2>
          </div>
          <Badge appearance="outline">Latest 20</Badge>
        </div>
        <Loadable query={audit}>
          {(events) =>
            events.length ? (
              <div className="table-scroll">
                <Table aria-label="Recent audit events">
                  <TableHeader>
                    <TableRow>
                      <TableHeaderCell>When</TableHeaderCell>
                      <TableHeaderCell>Who</TableHeaderCell>
                      <TableHeaderCell>Action</TableHeaderCell>
                      <TableHeaderCell>Subject</TableHeaderCell>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {events.map((event, index) => (
                      <TableRow key={`${event.occurredAt}-${index}`}>
                        <TableCell>{new Date(event.occurredAt).toLocaleString()}</TableCell>
                        <TableCell>{event.actor}</TableCell>
                        <TableCell>
                          <Badge appearance="outline">{event.action}</Badge>
                        </TableCell>
                        <TableCell>{event.subject ?? 'No subject'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <div className="knowledge-empty">
                <ShieldError24Regular />
                <strong>No audit events in this window.</strong>
              </div>
            )
          }
        </Loadable>
      </section>
    </section>
  );
}
