import { useState } from 'react';
import {
  Badge,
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
import { useQuery } from '@tanstack/react-query';
import { Loadable, useApi, useTeamQuery } from '../hooks';
import { formatDate } from '../types';

const severityColor = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'informative' } as const;

export function RisksPage() {
  const query = useTeamQuery<{
    riskIndex: number;
    risks: { code: string; severity: 'HIGH' | 'MEDIUM' | 'LOW'; message: string }[];
  }>('risks');
  return (
    <section aria-labelledby="risks-title">
      <Title2 as="h1" id="risks-title">
        Risks and alerts
      </Title2>
      <Loadable query={query}>
        {(data) => (
          <>
            <p>Planning risk index {data.riskIndex}/100 (deterministic, not a probability).</p>
            <ul>
              {data.risks.map((risk, index) => (
                <li key={`${risk.code}-${index}`}>
                  <Badge color={severityColor[risk.severity]}>{risk.severity}</Badge> {risk.message}
                </li>
              ))}
            </ul>
          </>
        )}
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
    <section aria-labelledby="forecast-title">
      <Title2 as="h1" id="forecast-title">
        Forecast range
      </Title2>
      <Loadable query={query}>
        {(data) =>
          data.status === 'OK' ? (
            <>
              <p>
                Typical completion {formatDate(data.p50)}; cautious completion {formatDate(data.p85)} ({data.runs}{' '}
                simulation runs from {data.historySampleSize} completed items).
              </p>
              <p>
                {data.calibration === 'BACKTESTED'
                  ? 'Backtested against past work.'
                  : `Not yet calibrated (${data.backtest.points} backtest points). Treat this as a range, not a probability.`}
              </p>
            </>
          ) : (
            <p>
              No forecast range:{' '}
              {data.status === 'INSUFFICIENT_HISTORY'
                ? 'not enough completed work with estimates and actuals.'
                : 'the plan cannot be scheduled to completion.'}
            </p>
          )
        }
      </Loadable>
      <h2>Forecast accuracy so far</h2>
      <Loadable query={calibration}>{(data) => <p>{accuracySentence(data.report)}</p>}</Loadable>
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
  return (
    <section aria-labelledby="knowledge-title">
      <Title2 as="h1" id="knowledge-title">
        Team knowledge
      </Title2>
      <Field label="Search policies, ADRs and runbooks you can access">
        <Input value={query} onChange={(_event, data) => setQuery(data.value)} />
      </Field>
      <ul>
        {(search.data ?? []).map((hit) => (
          <li key={hit.id}>
            <strong>{hit.url ? <a href={hit.url}>{hit.title}</a> : hit.title}</strong>{' '}
            <Badge appearance="outline">{hit.source}</Badge>
            <br />
            {hit.snippet}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function DataHealthPage() {
  const query = useTeamQuery<{
    asOfDate?: string;
    sourceTimestamps: Record<string, string>;
    sourceHealth: Record<string, { status: string; message?: string }>;
  }>('data-health');
  const audit = useTeamQuery<{ actor: string; action: string; subject?: string; occurredAt: string }[]>('audit', {
    limit: '20'
  });
  return (
    <section aria-labelledby="health-title">
      <Title2 as="h1" id="health-title">
        Data health and audit
      </Title2>
      <Loadable query={query}>
        {(data) => (
          <ul>
            <li>As of {formatDate(data.asOfDate)}</li>
            {Object.entries(data.sourceTimestamps).map(([source, at]) => (
              <li key={source}>
                {source}: refreshed {at}
              </li>
            ))}
            {Object.entries(data.sourceHealth).map(([source, health]) => (
              <li key={`health-${source}`}>
                {source}: {health.status.toLowerCase()} {health.message ? `(${health.message})` : ''}
              </li>
            ))}
          </ul>
        )}
      </Loadable>
      <h2>Recent audit events</h2>
      <Loadable query={audit}>
        {(events) => (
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
                <TableRow key={index}>
                  <TableCell>{event.occurredAt}</TableCell>
                  <TableCell>{event.actor}</TableCell>
                  <TableCell>{event.action}</TableCell>
                  <TableCell>{event.subject ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Loadable>
    </section>
  );
}
