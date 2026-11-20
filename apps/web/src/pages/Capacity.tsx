import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Title2
} from '@fluentui/react-components';
import { Loadable, useTeamQuery } from '../hooks';
import type { Assessment, CapacityResponse } from '../types';

function heat(allocated: number, supply: number): string {
  if (!supply) return 'transparent';
  const ratio = Math.min(1, allocated / supply);
  return ratio >= 0.95 ? '#f4c7c3' : ratio >= 0.7 ? '#fde8b5' : ratio > 0 ? '#d4edda' : 'transparent';
}

export function CapacityPage() {
  const capacity = useTeamQuery<CapacityResponse>('capacity');
  const assessment = useTeamQuery<Assessment>('assessment');
  return (
    <section aria-labelledby="capacity-title">
      <Title2 as="h1" id="capacity-title">
        Capacity and skills
      </Title2>
      <Loadable query={capacity}>
        {(data) => (
          <>
            <p>{data.equation}</p>
            <Table aria-label="Capacity by person">
              <TableHeader>
                <TableRow>
                  {[
                    'Person',
                    'Role',
                    'Gross',
                    'Leave and holidays',
                    'Overhead',
                    'Other work',
                    'Available for epic'
                  ].map((label) => (
                    <TableHeaderCell key={label}>{label}</TableHeaderCell>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.team.people.map((person) => (
                  <TableRow key={person.employeeId}>
                    <TableCell>{person.employeeName}</TableCell>
                    <TableCell>{person.role}</TableCell>
                    <TableCell>{person.grossHours} h</TableCell>
                    <TableCell>{person.leaveHours + person.holidayHours} h</TableCell>
                    <TableCell>{person.overheadHours} h</TableCell>
                    <TableCell>{person.otherAssignedHours} h</TableCell>
                    <TableCell>{person.availableForEpicHours} h</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </Loadable>
      <h2>Skill coverage</h2>
      <Loadable query={assessment}>
        {(data) => (
          <Table aria-label="Skill coverage heatmap">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Skill group</TableHeaderCell>
                <TableHeaderCell>Needed</TableHeaderCell>
                <TableHeaderCell>Qualified people (allocated / available)</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.evidence.plan.feasibility.groups.map((group) => (
                <TableRow key={group.key}>
                  <TableCell>{group.key}</TableCell>
                  <TableCell>{group.demandHours} h</TableCell>
                  <TableCell>
                    {group.qualifiedPeople.length
                      ? group.qualifiedPeople.map((person) => (
                          <span
                            key={person.employeeName}
                            style={{
                              background: heat(person.allocatedHours, person.supplyHours),
                              padding: '2px 6px',
                              marginRight: 6,
                              borderRadius: 4
                            }}
                          >
                            {person.employeeName} {person.allocatedHours}/{person.supplyHours} h
                          </span>
                        ))
                      : 'No qualified person'}
                  </TableCell>
                  <TableCell>{group.shortfallHours > 0 ? `${group.shortfallHours} h short` : 'Covered'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Loadable>
    </section>
  );
}
