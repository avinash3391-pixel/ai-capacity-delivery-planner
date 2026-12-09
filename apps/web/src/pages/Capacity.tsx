import { useState } from 'react';
import {
  Avatar,
  Badge,
  Button,
  ProgressBar,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Title2
} from '@fluentui/react-components';
import { Calendar24Regular, Gauge24Regular, Info24Regular, PeopleTeam24Regular } from '@fluentui/react-icons';
import { Loadable, useTeamQuery } from '../hooks';
import { formatDate, type Assessment, type CapacityResponse } from '../types';

function heat(allocated: number, supply: number): string {
  if (!supply) return 'heat-pill heat-pill--empty';
  const ratio = Math.min(1, allocated / supply);
  return `heat-pill heat-pill--${ratio >= 0.95 ? 'high' : ratio >= 0.7 ? 'medium' : 'low'}`;
}

export function CapacityPage() {
  const capacity = useTeamQuery<CapacityResponse>('capacity');
  const assessment = useTeamQuery<Assessment>('assessment');
  const [coverageFilter, setCoverageFilter] = useState<'ALL' | 'GAPS' | 'COVERED'>('ALL');
  return (
    <section className="capacity-page" aria-labelledby="capacity-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">Team planning window</span>
          <Title2 as="h1" id="capacity-title">
            Capacity and skills
          </Title2>
          <p>Qualified hours, individual commitments and skill-specific constraints.</p>
        </div>
      </div>

      <Loadable query={capacity}>
        {(data) => (
          <>
            <div className="summary-strip" aria-label="Team capacity summary">
              <div className="summary-metric">
                <span className="summary-metric__icon">
                  <PeopleTeam24Regular />
                </span>
                <span>
                  <small>Available for epic work</small>
                  <strong>{data.team.totals.availableForEpicHours} h</strong>
                </span>
              </div>
              <div className="summary-metric">
                <span className="summary-metric__icon">
                  <Gauge24Regular />
                </span>
                <span>
                  <small>Gross capacity</small>
                  <strong>{data.team.totals.grossHours} h</strong>
                </span>
              </div>
              <div className="summary-metric">
                <span className="summary-metric__icon">
                  <Calendar24Regular />
                </span>
                <span>
                  <small>Planning window</small>
                  <strong>
                    {formatDate(data.team.window.startDate).split(',')[0]} -{' '}
                    {formatDate(data.team.window.endDate).split(',')[0]}
                  </strong>
                </span>
                <Badge appearance="outline">{data.team.window.workingDays} working days</Badge>
              </div>
              <div className="summary-metric">
                <span>
                  <small>Recurring deductions</small>
                  <strong>{data.team.totals.leaveHours + data.team.totals.overheadHours} h</strong>
                </span>
              </div>
            </div>

            <section className="panel data-panel" aria-labelledby="person-capacity-title">
              <div className="panel-heading">
                <div>
                  <span className="panel-eyebrow">Capacity ledger</span>
                  <h2 id="person-capacity-title">Capacity by person</h2>
                </div>
                <Badge appearance="outline">{data.team.people.length} people</Badge>
              </div>
              <p className="panel-intro">{data.equation}</p>
              <div className="table-scroll">
                <Table aria-label="Capacity by person">
                  <TableHeader>
                    <TableRow>
                      {[
                        'Person',
                        'Gross',
                        'Leave and holidays',
                        'Overhead',
                        'Other work',
                        'Epic assigned',
                        'Available for epic'
                      ].map((label) => (
                        <TableHeaderCell key={label}>{label}</TableHeaderCell>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.team.people.map((person) => {
                      const utilization = person.availableForEpicHours
                        ? Math.min(1, person.epicAssignedHours / person.availableForEpicHours)
                        : 0;
                      return (
                        <TableRow key={person.employeeId}>
                          <TableCell>
                            <div className="person-cell">
                              <Avatar name={person.employeeName} color="colorful" size={32} />
                              <span>
                                <strong>{person.employeeName}</strong>
                                <small>{person.role}</small>
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>{person.grossHours} h</TableCell>
                          <TableCell>{person.leaveHours + person.holidayHours} h</TableCell>
                          <TableCell>{person.overheadHours} h</TableCell>
                          <TableCell>{person.otherAssignedHours} h</TableCell>
                          <TableCell>{person.epicAssignedHours} h</TableCell>
                          <TableCell>
                            <div className="available-cell">
                              <strong>{person.availableForEpicHours} h</strong>
                              <ProgressBar
                                value={utilization}
                                aria-label={`${person.employeeName} epic utilization`}
                                color={utilization >= 0.9 ? 'warning' : 'brand'}
                              />
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </section>
          </>
        )}
      </Loadable>

      <Loadable query={assessment}>
        {(data) => {
          const groups = data.evidence.plan.feasibility.groups;
          const gaps = groups.filter((group) => group.shortfallHours > 0);
          const visibleGroups = groups.filter((group) =>
            coverageFilter === 'ALL'
              ? true
              : coverageFilter === 'GAPS'
                ? group.shortfallHours > 0
                : group.shortfallHours === 0
          );
          const qualifiedPeople = new Set(groups.flatMap((group) => group.qualifiedPeople.map((person) => person.employeeName)));
          return (
            <section className="panel data-panel" aria-labelledby="skill-coverage-title">
              <div className="panel-heading">
                <div>
                  <span className="panel-eyebrow">Skill feasibility</span>
                  <h2 id="skill-coverage-title">Skill coverage</h2>
                </div>
                <Badge appearance="tint" color={data.evidence.capacity.skillShortfallHours ? 'danger' : 'success'}>
                  {data.evidence.capacity.skillShortfallHours
                    ? `${gaps.length} constrained skill group${gaps.length === 1 ? '' : 's'}`
                    : 'All skills covered'}
                </Badge>
              </div>

              <div className="coverage-overview" aria-label="Skill coverage summary">
                <div>
                  <span>Skill coverage summary</span>
                  <strong>{groups.length}</strong>
                  <small>Demand groups assessed</small>
                </div>
                <div className={gaps.length ? 'coverage-overview__metric--warning' : ''}>
                  <span>Constrained</span>
                  <strong>{gaps.length}</strong>
                  <small>{data.evidence.capacity.skillShortfallHours} h qualified shortfall</small>
                </div>
                <div>
                  <span>Qualified people</span>
                  <strong>{qualifiedPeople.size}</strong>
                  <small>Intermediate level or above</small>
                </div>
              </div>

              <div className="coverage-toolbar" aria-label="Skill coverage filters">
                <div className="segmented-control">
                  <Button
                    appearance={coverageFilter === 'ALL' ? 'primary' : 'secondary'}
                    aria-pressed={coverageFilter === 'ALL'}
                    onClick={() => setCoverageFilter('ALL')}
                  >
                    All groups
                  </Button>
                  <Button
                    appearance={coverageFilter === 'GAPS' ? 'primary' : 'secondary'}
                    aria-pressed={coverageFilter === 'GAPS'}
                    onClick={() => setCoverageFilter('GAPS')}
                  >
                    Gaps only
                  </Button>
                  <Button
                    appearance={coverageFilter === 'COVERED' ? 'primary' : 'secondary'}
                    aria-pressed={coverageFilter === 'COVERED'}
                    onClick={() => setCoverageFilter('COVERED')}
                  >
                    Covered only
                  </Button>
                </div>
                <span>{visibleGroups.length} shown</span>
              </div>

              {!groups.length ? (
                <div className="coverage-empty">
                  <Info24Regular aria-hidden="true" />
                  <div>
                    <strong>No skill demand is configured yet</strong>
                    <span>Add required skills to current Jira work or connect the Jira skills field to calculate coverage.</span>
                  </div>
                </div>
              ) : visibleGroups.length ? (
                <div className="table-scroll">
                  <Table aria-label="Skill coverage heatmap">
                    <TableHeader>
                      <TableRow>
                        <TableHeaderCell>Skill group</TableHeaderCell>
                        <TableHeaderCell>Needed</TableHeaderCell>
                        <TableHeaderCell>Qualified people (allocated / available)</TableHeaderCell>
                        <TableHeaderCell>Coverage</TableHeaderCell>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleGroups.map((group) => {
                        const covered = Math.max(0, group.demandHours - group.shortfallHours);
                        const coverage = group.demandHours ? Math.min(1, covered / group.demandHours) : 1;
                        return (
                          <TableRow key={group.key}>
                            <TableCell>
                              <strong>{group.key}</strong>
                            </TableCell>
                            <TableCell>{group.demandHours} h</TableCell>
                            <TableCell>
                              <div className="heat-list">
                                {group.qualifiedPeople.length
                                  ? group.qualifiedPeople.map((person) => (
                                      <span key={person.employeeName} className={heat(person.allocatedHours, person.supplyHours)}>
                                        {person.employeeName} {person.allocatedHours}/{person.supplyHours} h
                                      </span>
                                    ))
                                  : <span className="heat-pill heat-pill--empty">No qualified person</span>}
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="coverage-cell">
                                <ProgressBar
                                  value={coverage}
                                  color={coverage < 1 ? 'error' : 'success'}
                                  aria-label={`${group.key} skill coverage`}
                                />
                                <strong>{group.shortfallHours > 0 ? `${group.shortfallHours} h short` : 'Covered'}</strong>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="coverage-empty coverage-empty--filtered">
                  <Info24Regular aria-hidden="true" />
                  <div>
                    <strong>No groups match this view</strong>
                    <span>Choose another filter to see the full skill-coverage assessment.</span>
                  </div>
                </div>
              )}
              <p className="capacity-note">
                Pooled team hours do not close a qualified-skill gap. Coverage counts only people at the required skill
                level.
              </p>
            </section>
          );
        }}
      </Loadable>
    </section>
  );
}
