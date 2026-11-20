import {
  Badge,
  Button,
  Card,
  CardHeader,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Text,
  Title2
} from '@fluentui/react-components';
import { TEAM_ID } from '../api';
import { Loadable, useApi, useTeamQuery } from '../hooks';
import { formatDate, verdictLabel, type Assessment } from '../types';

const intent = { FEASIBLE: 'success', AT_RISK: 'warning', NOT_FEASIBLE: 'error', NOT_ENOUGH_DATA: 'info' } as const;

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <Card style={{ minWidth: 180 }}>
      <CardHeader header={<Text weight="semibold">{label}</Text>} />
      <Text size={500}>{value}</Text>
    </Card>
  );
}

export function OverviewPage() {
  const api = useApi();
  const query = useTeamQuery<Assessment>('assessment');
  return (
    <Loadable query={query}>
      {(assessment) => {
        const { capacity, schedule, dates } = assessment.evidence;
        const { plan } = assessment.evidence;
        const forecast = schedule.forecast;
        return (
          <section aria-labelledby="overview-title">
            <Title2 as="h1" id="overview-title">
              Delivery overview
            </Title2>
            <MessageBar intent={intent[assessment.verdict]} style={{ margin: '12px 0' }}>
              <MessageBarBody>
                <MessageBarTitle>Decision: {verdictLabel[assessment.verdict]}</MessageBarTitle>
                {assessment.reason}
              </MessageBarBody>
            </MessageBar>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <Kpi label="Target" value={formatDate(plan.targetDate)} />
              <Kpi label="Earliest completion" value={formatDate(schedule.earliestCompletionDate)} />
              <Kpi label="Available for epic work" value={`${capacity.availableHours} h`} />
              <Kpi label="Remaining effort" value={`${capacity.requiredHours} h`} />
              <Kpi label="Skill-aware shortfall" value={`${capacity.skillShortfallHours} h`} />
            </div>
            <p>
              <Text>Capacity: {capacity.formula}</Text>
            </p>
            {schedule.criticalPath.length > 0 && <p>Driven by: {schedule.criticalPath.join(' → ')}</p>}
            {forecast?.status === 'OK' && (
              <p>
                Simulated range (
                {forecast.calibration === 'BACKTESTED'
                  ? 'backtested'
                  : 'not yet calibrated — a range, not a probability'}
                ): typical {formatDate(forecast.p50)}, cautious {formatDate(forecast.p85)}
              </p>
            )}
            <h2>Recommended actions</h2>
            <ul>
              {plan.recommendations.slice(0, 5).map((recommendation) => (
                <li key={recommendation.id}>
                  <Text weight="semibold">{recommendation.title}</Text>
                  {plan.recoveryPlan?.recommendationIds.includes(recommendation.id) && (
                    <Badge appearance="tint" color="brand" style={{ marginLeft: 8 }}>
                      recovery plan
                    </Badge>
                  )}
                  <br />
                  {recommendation.impact} Trade-off: {recommendation.tradeOff}
                </li>
              ))}
            </ul>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button onClick={() => void api.download(`/v1/teams/${TEAM_ID}/exports/plan.csv`, 'plan.csv')}>
                Export CSV
              </Button>
              <Button onClick={() => void api.download(`/v1/teams/${TEAM_ID}/exports/plan.pptx`, 'plan.pptx')}>
                Export PowerPoint
              </Button>
            </div>
            <p>
              <Text size={200}>
                As of {formatDate(dates.asOfDate)}. Planning risk index {plan.healthScore}/100 — a deterministic index,
                not a delivery probability.
              </Text>
            </p>
          </section>
        );
      }}
    </Loadable>
  );
}
