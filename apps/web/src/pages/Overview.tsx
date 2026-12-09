import type { CSSProperties, ReactNode } from 'react';
import { Badge, Button, ProgressBar, Title2, Tooltip } from '@fluentui/react-components';
import {
  ArrowDownload24Regular,
  ArrowRight24Regular,
  Calendar24Regular,
  ChartMultiple24Regular,
  Gauge24Regular,
  PeopleTeam24Regular,
  Sparkle24Regular,
  Warning24Regular
} from '@fluentui/react-icons';
import { useNavigate } from 'react-router';
import { TEAM_ID } from '../api';
import { Loadable, useApi, useTeamQuery } from '../hooks';
import { formatDate, verdictLabel, type Assessment } from '../types';

const verdictColor = {
  FEASIBLE: 'success',
  AT_RISK: 'warning',
  NOT_FEASIBLE: 'danger',
  NOT_ENOUGH_DATA: 'informative'
} as const;

const day = 86_400_000;
const asUtc = (date?: string) => (date ? Date.parse(`${date}T00:00:00Z`) : Number.NaN);
const deltaDays = (from?: string, to?: string) => Math.round((asUtc(to) - asUtc(from)) / day);

function Kpi({
  label,
  value,
  detail,
  icon,
  tone = 'neutral'
}: {
  label: string;
  value: string;
  detail: string;
  icon: ReactNode;
  tone?: 'neutral' | 'positive' | 'warning' | 'danger';
}) {
  return (
    <article className={`metric-card metric-card--${tone}`}>
      <div className="metric-card__top">
        <span>{label}</span>
        <span className="metric-card__icon">{icon}</span>
      </div>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

export function buildPlannerBrief(assessment: Assessment): string {
  const { capacity, schedule, plan } = assessment.evidence;
  const targetSlip = deltaDays(plan.targetDate, schedule.earliestCompletionDate);
  const recovery = plan.recoveryPlan;
  const recoveryRecommendation = plan.recommendations.find((entry) =>
    recovery?.recommendationIds.includes(entry.id)
  );

  if (assessment.verdict === 'FEASIBLE') {
    return `The current plan meets ${formatDate(plan.targetDate)} with ${capacity.availableHours} h available and no qualified-skill shortfall. Protect the critical path from new work.`;
  }
  if (recovery?.meetsTarget && recoveryRecommendation) {
    return `${recoveryRecommendation.title} closes the ${capacity.skillShortfallHours} h skill gap and brings completion from ${formatDate(schedule.earliestCompletionDate)} back to the ${formatDate(plan.targetDate)} target. This is a planning recommendation, not an automatic assignment.`;
  }
  if (targetSlip > 0) {
    return `The plan is ${targetSlip} day${targetSlip === 1 ? '' : 's'} past target. ${capacity.skillShortfallHours} h of qualified capacity is still uncovered, so the next decision should reduce scope, change the critical path, or move the date.`;
  }
  return 'The current evidence does not support a firm delivery date yet. Resolve the listed data gaps before committing to a target.';
}

export function OverviewPage() {
  const api = useApi();
  const navigate = useNavigate();
  const query = useTeamQuery<Assessment>('assessment');
  return (
    <Loadable query={query}>
      {(assessment) => {
        const { capacity, schedule, dates, plan, issues } = assessment.evidence;
        const forecast = schedule.forecast;
        const targetSlip = Math.max(0, deltaDays(plan.targetDate, schedule.earliestCompletionDate));
        const utilization = capacity.availableHours
          ? Math.min(100, Math.round((capacity.requiredHours / capacity.availableHours) * 100))
          : 0;
        const highRisks = plan.risks.filter((risk) => risk.severity === 'HIGH').length;
        const recoveryCount = plan.recoveryPlan?.recommendationIds.length ?? 0;
        const brief = buildPlannerBrief(assessment);
        const gaugeStyle = { '--gauge-value': `${utilization}%` } as CSSProperties;

        return (
          <section className="overview-page" aria-labelledby="overview-title">
            <div className="page-heading">
              <div>
                <span className="page-eyebrow">Team Phoenix / {assessment.evidence.epicId}</span>
                <Title2 as="h1" id="overview-title">
                  Delivery command center
                </Title2>
                <p>What can change the outcome, based on today&apos;s delivery evidence.</p>
              </div>
              <div className="page-heading__actions">
                <Tooltip content="Download the current schedule as CSV" relationship="description">
                  <Button
                    appearance="secondary"
                    icon={<ArrowDownload24Regular />}
                    onClick={() => void api.download(`/v1/teams/${TEAM_ID}/exports/plan.csv`, 'plan.csv')}
                  >
                    Export CSV
                  </Button>
                </Tooltip>
                <Tooltip content="Download the executive plan as PowerPoint" relationship="description">
                  <Button
                    appearance="secondary"
                    icon={<ArrowDownload24Regular />}
                    onClick={() => void api.download(`/v1/teams/${TEAM_ID}/exports/plan.pptx`, 'plan.pptx')}
                  >
                    Export PowerPoint
                  </Button>
                </Tooltip>
              </div>
            </div>

            <div className={`overview-decision overview-decision--${assessment.verdict.toLowerCase()}`}>
              <div className="overview-decision__main">
                <div className="overview-decision__label">
                  <Badge appearance="tint" color={verdictColor[assessment.verdict]}>
                    Decision: {verdictLabel[assessment.verdict]}
                  </Badge>
                  <span>Deterministic assessment</span>
                </div>
                <h2>
                  {assessment.verdict === 'FEASIBLE'
                    ? 'The target is within reach.'
                    : plan.recoveryPlan?.meetsTarget
                      ? 'One focused change can recover the date.'
                      : 'The current plan misses the committed date.'}
                </h2>
                <p>{assessment.reason}</p>
                <div className="overview-decision__facts">
                  <div>
                    <span>Target</span>
                    <strong>{formatDate(plan.targetDate)}</strong>
                  </div>
                  <div>
                    <span>Earliest completion</span>
                    <strong>{formatDate(schedule.earliestCompletionDate)}</strong>
                  </div>
                  <div>
                    <span>Target variance</span>
                    <strong>{targetSlip ? `${targetSlip} days late` : 'On target'}</strong>
                  </div>
                  <div>
                    <span>Recovery plan</span>
                    <strong>{recoveryCount ? `${recoveryCount} action${recoveryCount === 1 ? '' : 's'}` : 'Needs a decision'}</strong>
                  </div>
                </div>
              </div>
              <div className="overview-decision__brief">
                <div className="overview-brief__title">
                  <Sparkle24Regular />
                  <span>Planner brief</span>
                  <Badge appearance="outline">Evidence-based</Badge>
                </div>
                <p>{brief}</p>
                <Button appearance="primary" icon={<ArrowRight24Regular />} onClick={() => navigate('/classic/scenarios')}>
                  Test the recovery move
                </Button>
              </div>
            </div>

            <div className="metric-grid" aria-label="Delivery metrics">
              <Kpi
                label="Available capacity"
                value={`${capacity.availableHours} h`}
                detail={`${capacity.gapHours} h above pooled demand`}
                icon={<PeopleTeam24Regular />}
                tone="positive"
              />
              <Kpi
                label="Remaining effort"
                value={`${capacity.requiredHours} h`}
                detail={`${utilization}% of available capacity`}
                icon={<Gauge24Regular />}
              />
              <Kpi
                label="Qualified skill gap"
                value={`${capacity.skillShortfallHours} h`}
                detail="React Native is the constrained skill"
                icon={<Warning24Regular />}
                tone={capacity.skillShortfallHours > 0 ? 'danger' : 'positive'}
              />
              <Kpi
                label="Planning risk"
                value={`${plan.healthScore}/100`}
                detail={`${highRisks} high-severity risk${highRisks === 1 ? '' : 's'}`}
                icon={<ChartMultiple24Regular />}
                tone={highRisks > 0 ? 'warning' : 'positive'}
              />
              <Kpi
                label="Cautious forecast"
                value={forecast?.status === 'OK' ? formatDate(forecast.p85) : 'Not available'}
                detail={forecast?.status === 'OK' ? 'P85 range, not a probability' : 'Insufficient history'}
                icon={<Calendar24Regular />}
              />
            </div>

            <div className="overview-grid">
              <section className="panel panel--timeline" aria-labelledby="delivery-path-title">
                <div className="panel-heading">
                  <div>
                    <span className="panel-eyebrow">Schedule</span>
                    <h2 id="delivery-path-title">Delivery path</h2>
                  </div>
                  <Badge appearance="outline">
                    {schedule.criticalPath.length ? `${schedule.criticalPath.length} critical items` : 'No critical path'}
                  </Badge>
                </div>
                <div className="delivery-timeline">
                  <div className="delivery-timeline__line" aria-hidden="true" />
                  <div className="delivery-milestone delivery-milestone--past">
                    <span>{formatDate(dates.asOfDate)}</span>
                    <strong>Planning as-of</strong>
                    <small>Current evidence</small>
                  </div>
                  <div className="delivery-milestone delivery-milestone--target">
                    <span>{formatDate(plan.targetDate)}</span>
                    <strong>Committed target</strong>
                    <small>Delivery date</small>
                  </div>
                  <div className="delivery-milestone delivery-milestone--current">
                    <span>{formatDate(schedule.earliestCompletionDate)}</span>
                    <strong>Current plan</strong>
                    <small>{targetSlip ? `+${targetSlip} days` : 'Meets target'}</small>
                  </div>
                  {forecast?.status === 'OK' && (
                    <div className="delivery-milestone delivery-milestone--forecast">
                      <span>{formatDate(forecast.p85)}</span>
                      <strong>Cautious range</strong>
                      <small>{forecast.calibration === 'BACKTESTED' ? 'Backtested' : 'Uncalibrated'}</small>
                    </div>
                  )}
                </div>
                <div className="critical-path">
                  <strong>
                    Driven by: {schedule.criticalPath.length ? schedule.criticalPath.join(' -> ') : 'No blocking sequence'}
                  </strong>
                </div>
              </section>

              <section className="panel panel--capacity" aria-labelledby="capacity-balance-title">
                <div className="panel-heading">
                  <div>
                    <span className="panel-eyebrow">Capacity</span>
                    <h2 id="capacity-balance-title">Available vs. needed</h2>
                  </div>
                </div>
                <div className="capacity-gauge-layout">
                  <div className="capacity-gauge" style={gaugeStyle}>
                    <div>
                      <strong>{utilization}%</strong>
                      <span>allocated</span>
                    </div>
                  </div>
                  <div className="capacity-balance">
                    <div>
                      <span>Remaining effort</span>
                      <strong>{capacity.requiredHours} h</strong>
                    </div>
                    <div>
                      <span>Available</span>
                      <strong>{capacity.availableHours} hours</strong>
                    </div>
                    <div className="capacity-balance__warning">
                      <span>Skill-qualified gap</span>
                      <strong>{capacity.skillShortfallHours} h</strong>
                    </div>
                  </div>
                </div>
                <ProgressBar value={Math.max(0, Math.min(1, utilization / 100))} aria-label="Capacity allocated" />
                <p className="capacity-formula">{capacity.formula}</p>
              </section>
            </div>

            <div className="overview-grid overview-grid--actions">
              <section className="panel panel--recommendations" aria-labelledby="recommended-actions-title">
                <div className="panel-heading">
                  <div>
                    <span className="panel-eyebrow">Decision support</span>
                    <h2 id="recommended-actions-title">Recommended actions</h2>
                  </div>
                  <Button appearance="subtle" icon={<ArrowRight24Regular />} onClick={() => navigate('/classic/scenarios')}>
                    Compare scenarios
                  </Button>
                </div>
                <div className="recommendation-list">
                  {plan.recommendations.slice(0, 4).map((recommendation, index) => {
                    const inRecovery = plan.recoveryPlan?.recommendationIds.includes(recommendation.id);
                    return (
                      <article className={`recommendation-row ${inRecovery ? 'recommendation-row--selected' : ''}`} key={recommendation.id}>
                        <div className="recommendation-row__rank" aria-hidden="true">
                          <span>{String(index + 1).padStart(2, '0')}</span>
                          <small>option</small>
                        </div>
                        <div className="recommendation-row__body">
                          <div className="recommendation-row__heading">
                            <h3>{recommendation.title}</h3>
                            {inRecovery && (
                              <Badge appearance="tint" color="brand">
                                Best recovery
                              </Badge>
                            )}
                          </div>
                          <div className="recommendation-row__impact">
                            <span>Expected impact</span>
                            <p>{recommendation.impact}</p>
                          </div>
                          <div className="recommendation-row__footer">
                            <small><strong>Trade-off</strong> {recommendation.tradeOff}</small>
                            <Button appearance="subtle" size="small" icon={<ArrowRight24Regular />} onClick={() => navigate('/classic/scenarios')}>
                              Compare
                            </Button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>

              <aside className="panel panel--drivers" aria-labelledby="delivery-drivers-title">
                <div className="panel-heading">
                  <div>
                    <span className="panel-eyebrow">Evidence</span>
                    <h2 id="delivery-drivers-title">Why the plan moved</h2>
                  </div>
                </div>
                <div className="driver-list">
                  {issues.slice(0, 4).map((issue, index) => (
                    <div className="driver-row" key={`${issue.severity}-${issue.message}-${index}`}>
                      <span className={`driver-row__dot driver-row__dot--${issue.severity.toLowerCase()}`} />
                      <div>
                        <Badge appearance="outline" color={issue.severity === 'HIGH' ? 'danger' : 'warning'}>
                          {issue.severity}
                        </Badge>
                        <p>{issue.message}</p>
                      </div>
                    </div>
                  ))}
                </div>
                <Button appearance="secondary" icon={<ArrowRight24Regular />} onClick={() => navigate('/classic/risks')}>
                  View all risks
                </Button>
              </aside>
            </div>

            <footer className="overview-footnote">
              <span>As of {formatDate(dates.asOfDate)}</span>
              <span>Risk index {plan.healthScore}/100 is deterministic, not a delivery probability.</span>
            </footer>
          </section>
        );
      }}
    </Loadable>
  );
}
