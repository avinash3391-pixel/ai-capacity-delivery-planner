import { useState, type CSSProperties } from 'react';
import {
  Badge,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Title2
} from '@fluentui/react-components';
import {
  Calendar24Regular,
  Checkmark24Regular,
  Clock24Regular,
  Warning24Regular
} from '@fluentui/react-icons';
import { useTeamQuery } from '../hooks';
import { formatDate } from '../types';

interface QuantileEstimate {
  requiredHours: number;
  completionDate?: string;
  requiredWorkingDays?: number;
  availableCapacityHours: number;
  skillShortfallHours: number;
  withinSprint: boolean;
}

interface SprintEstimate {
  sprintName: string;
  startDate: string;
  endDate: string;
  scheduleStartDate: string;
  sprintWorkingDays: number;
  workItemCount: number;
  configuredRemainingHours: number;
  status: 'OK' | 'INSUFFICIENT_HISTORY';
  calibration: 'CALIBRATED' | 'UNCALIBRATED';
  estimates: Record<'p25' | 'p50' | 'p75', QuantileEstimate>;
  evidence: {
    workItemId: string;
    title: string;
    status: 'OK' | 'INSUFFICIENT_HISTORY';
    sampleSize: number;
    p25Hours?: number;
    p50Hours?: number;
    p75Hours?: number;
  }[];
  assumptions: string[];
}

export function SprintEstimatePage() {
  const [draftSprint, setDraftSprint] = useState('Sprint 42');
  const [sprintName, setSprintName] = useState('Sprint 42');
  const estimate = useTeamQuery<SprintEstimate>(`sprints/${encodeURIComponent(sprintName)}/estimate`);
  const maxDays = estimate.data
    ? Math.max(
        1,
        estimate.data.sprintWorkingDays,
        ...Object.values(estimate.data.estimates).map((entry) => entry.requiredWorkingDays ?? 0)
      )
    : 1;

  return (
    <section className="sprint-estimate-page" aria-labelledby="sprint-estimate-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Skill-aware schedule</span>
          <Title2 as="h1" id="sprint-estimate-title">Sprint duration</Title2>
          <p>Historical effort ranges scheduled against each qualified person’s daily capacity.</p>
        </div>
        <form className="sprint-selector" onSubmit={(event) => { event.preventDefault(); if (draftSprint.trim()) setSprintName(draftSprint.trim()); }}>
          <Field label="Sprint name"><Input value={draftSprint} onChange={(_event, data) => setDraftSprint(data.value)} /></Field>
          <Button type="submit" appearance="primary" icon={<Calendar24Regular />}>Estimate</Button>
        </form>
      </div>

      {estimate.isLoading && <Spinner label="Scheduling sprint effort" />}
      {estimate.error && <MessageBar intent="error"><MessageBarBody>{estimate.error instanceof Error ? estimate.error.message : 'Sprint estimate failed.'}</MessageBarBody></MessageBar>}
      {estimate.data && (
        <>
          {estimate.data.status === 'INSUFFICIENT_HISTORY' && (
            <MessageBar intent="warning"><MessageBarBody>Some items lack at least three similar completed records. Configured remaining hours are used and the estimate remains uncalibrated.</MessageBarBody></MessageBar>
          )}
          <div className="sprint-kpis" aria-label="Sprint estimate KPIs">
            <div><span>P50 effort</span><strong>{estimate.data.estimates.p50.requiredHours} h</strong><small>{estimate.data.configuredRemainingHours} h configured</small></div>
            <div><span>Required days</span><strong>{estimate.data.estimates.p50.requiredWorkingDays ?? 'N/A'}</strong><small>{estimate.data.sprintWorkingDays} available in sprint</small></div>
            <div><span>Completion</span><strong>{formatDate(estimate.data.estimates.p50.completionDate)}</strong><small>{estimate.data.estimates.p50.withinSprint ? 'Within sprint' : 'After sprint end'}</small></div>
            <div><span>Skill shortfall</span><strong>{estimate.data.estimates.p50.skillShortfallHours} h</strong><small>{estimate.data.workItemCount} open items</small></div>
          </div>

          <section className="sprint-analysis-grid">
            <div className="panel sprint-range-panel" aria-labelledby="range-title">
              <div className="panel-heading"><div><span className="page-eyebrow">Completion range</span><h2 id="range-title">Required working days</h2></div><Badge appearance="outline">{estimate.data.calibration}</Badge></div>
              <div className="sprint-range-chart" role="img" aria-label="P25, P50 and P75 sprint duration bars">
                {(Object.entries(estimate.data.estimates) as [keyof SprintEstimate['estimates'], QuantileEstimate][]).map(([key, value]) => (
                  <div className="sprint-range-row" key={key}>
                    <strong>{key.toUpperCase()}</strong>
                    <div className="sprint-range-track"><span className={key === 'p50' ? 'is-typical' : ''} style={{ '--bar-width': `${((value.requiredWorkingDays ?? 0) / maxDays) * 100}%` } as CSSProperties}>{value.requiredWorkingDays ?? 'n/a'} days</span></div>
                    <span>{formatDate(value.completionDate)}</span>
                  </div>
                ))}
                <div className="sprint-window-marker"><Calendar24Regular /> Sprint ends {formatDate(estimate.data.endDate)} after {estimate.data.sprintWorkingDays} working days.</div>
              </div>
            </div>

            <aside className="panel sprint-method-panel">
              <span className="page-eyebrow">Method</span>
              <h2>What sets this estimate</h2>
              <ul>
                <li><Clock24Regular /> Similar completed work adjusts remaining effort.</li>
                <li><Checkmark24Regular /> Qualified capacity is allocated by person and skill.</li>
                <li><Warning24Regular /> Leave, meetings, overhead, commitments and dependencies are deducted or scheduled.</li>
              </ul>
            </aside>
          </section>

          <section className="panel table-scroll" aria-labelledby="estimate-evidence-title">
            <div className="panel-heading"><div><span className="page-eyebrow">Evidence</span><h2 id="estimate-evidence-title">Item effort basis</h2></div></div>
            <Table aria-label="Sprint estimate evidence">
              <TableHeader><TableRow><TableHeaderCell>Work item</TableHeaderCell><TableHeaderCell>Sample</TableHeaderCell><TableHeaderCell>P25</TableHeaderCell><TableHeaderCell>P50</TableHeaderCell><TableHeaderCell>P75</TableHeaderCell><TableHeaderCell>Status</TableHeaderCell></TableRow></TableHeader>
              <TableBody>{estimate.data.evidence.map((item) => <TableRow key={item.workItemId}><TableCell><strong>{item.workItemId}</strong><small>{item.title}</small></TableCell><TableCell>{item.sampleSize}</TableCell><TableCell>{item.p25Hours ?? 'Configured'}{item.p25Hours === undefined ? '' : ' h'}</TableCell><TableCell>{item.p50Hours ?? 'Configured'}{item.p50Hours === undefined ? '' : ' h'}</TableCell><TableCell>{item.p75Hours ?? 'Configured'}{item.p75Hours === undefined ? '' : ' h'}</TableCell><TableCell><Badge appearance="tint" color={item.status === 'OK' ? 'success' : 'warning'}>{item.status === 'OK' ? 'Similar history' : 'Fallback'}</Badge></TableCell></TableRow>)}</TableBody>
            </Table>
          </section>
        </>
      )}
    </section>
  );
}
