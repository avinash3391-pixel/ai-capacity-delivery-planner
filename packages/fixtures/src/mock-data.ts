import type { PlanningDataset } from '@planner/domain';

const MOCK_AS_OF_DATE = '2026-11-20';

function dateAfterDays(days: number): string {
  const date = new Date(`${MOCK_AS_OF_DATE}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const mockPlanningDataset: PlanningDataset = {
  teamId: 'phoenix',
  teamName: 'Team Phoenix',
  currentSprintName: 'Sprint 42',
  asOfDate: MOCK_AS_OF_DATE,
  planningWindow: {
    startDate: dateAfterDays(0),
    endDate: dateAfterDays(27),
    hoursPerWorkday: 8,
    workdaysPerWeek: 5,
    capacityGranularity: 'AGGREGATE'
  },
  sourceTimestamps: { mock: `${MOCK_AS_OF_DATE}T09:00:00Z` },
  leaveScheduleAvailable: true,
  dataSource: 'MOCK',
  employees: [
    {
      id: 'resource-a',
      name: 'Resource A',
      teamId: 'phoenix',
      role: 'Backend Engineer',
      capacityHours: 160,
      unavailableHours: 80,
      committedHours: 70,
      leavePeriods: [{ startDate: dateAfterDays(2), endDate: dateAfterDays(3) }],
      skills: [
        { name: 'Java', level: 'ADVANCED', yearsExperience: 7, source: 'WORKDAY' },
        { name: 'Spring Boot', level: 'ADVANCED', yearsExperience: 5, source: 'PROJECT_HISTORY' }
      ]
    },
    {
      id: 'resource-b',
      name: 'Resource B',
      teamId: 'phoenix',
      role: 'Full Stack Engineer',
      capacityHours: 160,
      unavailableHours: 16,
      committedHours: 80,
      leavePeriods: [],
      skills: [
        { name: 'Java', level: 'ADVANCED', yearsExperience: 6, source: 'WORKDAY' },
        { name: 'React', level: 'ADVANCED', yearsExperience: 5, source: 'WORKDAY' },
        { name: 'React Native', level: 'INTERMEDIATE', yearsExperience: 2, source: 'PROJECT_HISTORY' }
      ]
    },
    {
      id: 'resource-c',
      name: 'Resource C',
      teamId: 'phoenix',
      role: 'Frontend Engineer',
      capacityHours: 160,
      unavailableHours: 8,
      committedHours: 48,
      leavePeriods: [{ startDate: dateAfterDays(8), endDate: dateAfterDays(9) }],
      skills: [
        { name: 'React', level: 'ADVANCED', yearsExperience: 6, source: 'WORKDAY' },
        { name: 'TypeScript', level: 'ADVANCED', yearsExperience: 5, source: 'WORKDAY' }
      ]
    },
    {
      id: 'resource-d',
      name: 'Resource D',
      teamId: 'phoenix',
      role: 'QA Engineer',
      capacityHours: 160,
      unavailableHours: 16,
      committedHours: 40,
      leavePeriods: [{ startDate: dateAfterDays(16), endDate: dateAfterDays(17) }],
      skills: [
        { name: 'QA Automation', level: 'ADVANCED', yearsExperience: 6, source: 'WORKDAY' },
        { name: 'API Testing', level: 'ADVANCED', yearsExperience: 4, source: 'PROJECT_HISTORY' }
      ]
    }
  ],
  dependencies: [
    {
      id: 'dep-pofc-api',
      name: 'POFC Backend API',
      ownerTeam: 'MFG Backend',
      requiredDate: dateAfterDays(24),
      forecastDate: dateAfterDays(26),
      status: 'LATE'
    }
  ],
  workItems: [
    {
      id: 'PDS-117632',
      title: 'POFC Mobile Enablement',
      description: 'Deliver mobile self-service workflows for POFC customers.',
      type: 'EPIC',
      priority: 'CRITICAL',
      estimateHours: 285,
      remainingHours: 285,
      requiredSkills: ['React Native', 'Java', 'QA Automation'],
      targetDate: dateAfterDays(27),
      status: 'IN_PROGRESS',
      dependencyIds: ['dep-pofc-api']
    },
    {
      id: 'TASK-2',
      title: 'High-priority Java API integration',
      description: 'Integrate the mobile service with the POFC backend API.',
      type: 'TASK',
      priority: 'CRITICAL',
      estimateHours: 64,
      remainingHours: 64,
      requiredSkills: ['Java'],
      assignedEmployeeId: 'resource-a',
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(25),
      status: 'IN_PROGRESS',
      dependencyIds: []
    },
    {
      id: 'TASK-3',
      title: 'Lower-priority Java enhancement',
      description: 'Add validation and error handling to the existing Java service.',
      type: 'TASK',
      priority: 'LOW',
      estimateHours: 48,
      remainingHours: 40,
      requiredSkills: ['Java'],
      assignedEmployeeId: 'resource-b',
      sprintName: 'Sprint 42',
      isCarryOver: true,
      targetDate: dateAfterDays(16),
      status: 'IN_PROGRESS',
      dependencyIds: []
    },
    {
      id: 'TASK-4',
      title: 'POFC React Native mobile UI',
      description: 'Build the mobile screens for the POFC account workflow.',
      type: 'TASK',
      priority: 'HIGH',
      estimateHours: 80,
      remainingHours: 80,
      requiredSkills: ['React Native'],
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(26),
      status: 'NOT_STARTED',
      dependencyIds: ['dep-pofc-api']
    },
    {
      id: 'PDS-117645',
      title: 'BUG: Mobile checkout layout breaks on narrow screens',
      description: 'The checkout confirmation buttons overlap on narrow mobile screens.',
      type: 'BUG',
      priority: 'HIGH',
      estimateHours: 12,
      remainingHours: 8,
      requiredSkills: ['React', 'TypeScript'],
      assignedEmployeeId: 'resource-c',
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(25),
      status: 'IN_PROGRESS',
      dependencyIds: []
    },
    {
      id: 'PDS-117650',
      title: 'Add API contract test coverage',
      description: 'Add automated contract tests for the mobile account endpoints.',
      type: 'TASK',
      priority: 'MEDIUM',
      estimateHours: 16,
      remainingHours: 16,
      requiredSkills: ['API Testing'],
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(26),
      status: 'NOT_STARTED',
      dependencyIds: []
    },
    {
      id: 'PDS-117655',
      title: 'POFC integration QA and release readiness',
      description:
        'Complete end-to-end validation, regression coverage, and release readiness for the mobile workflow.',
      type: 'TASK',
      priority: 'CRITICAL',
      estimateHours: 117,
      remainingHours: 117,
      requiredSkills: ['QA Automation', 'API Testing'],
      assignedEmployeeId: 'resource-d',
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(27),
      status: 'NOT_STARTED',
      dependencyIds: ['dep-pofc-api']
    }
  ]
};

export const enrichedMockPlanningDataset: PlanningDataset = (() => {
  const dataset = structuredClone(mockPlanningDataset);
  dataset.teamName = 'Team Phoenix - Enriched Demo';
  if (dataset.planningWindow) dataset.planningWindow.endDate = dateAfterDays(35);
  dataset.portfolioItems = [
    {
      id: 'AHA-FEATURE-POFC-1',
      name: 'POFC Mobile Customer Self-Service',
      priority: 'CRITICAL',
      jiraIssueId: 'PDS-117632',
      targetDate: dateAfterDays(35)
    },
    {
      id: 'AHA-FEATURE-OPS-2',
      name: 'Developer Platform Reliability',
      priority: 'MEDIUM',
      targetDate: dateAfterDays(60)
    }
  ];
  dataset.employees.push(
    {
      id: 'resource-e',
      name: 'Resource E',
      teamId: 'phoenix',
      role: 'Associate Software Engineer',
      capacityHours: 80,
      unavailableHours: 16,
      committedHours: 48,
      leavePeriods: [],
      skills: [
        { name: 'TypeScript', level: 'INTERMEDIATE', yearsExperience: 1.5, source: 'MANAGER_VALIDATED' },
        { name: 'SQL', level: 'BEGINNER', yearsExperience: 0.5, source: 'SELF_DECLARED' }
      ]
    },
    {
      id: 'resource-f',
      name: 'Resource F',
      teamId: 'phoenix',
      role: 'Platform Engineer',
      capacityHours: 160,
      unavailableHours: 32,
      committedHours: 72,
      leavePeriods: [{ startDate: dateAfterDays(14), endDate: dateAfterDays(20) }],
      skills: [
        { name: 'Kubernetes', level: 'EXPERT', yearsExperience: 6, source: 'WORKDAY' },
        { name: 'CI/CD', level: 'ADVANCED', yearsExperience: 5, source: 'MANAGER_VALIDATED' },
        { name: 'Java', level: 'INTERMEDIATE', yearsExperience: 2, source: 'PROJECT_HISTORY' }
      ]
    }
  );
  dataset.dependencies.push({
    id: 'dep-identity-sdk',
    name: 'Mobile Identity SDK Approval',
    ownerTeam: 'Identity Platform',
    requiredDate: dateAfterDays(25),
    forecastDate: dateAfterDays(25),
    status: 'ON_TRACK'
  });

  const epic = dataset.workItems.find((item) => item.id === 'PDS-117632');
  if (epic) {
    epic.remainingHours = 339;
    epic.targetDate = dateAfterDays(35);
    epic.requiredSkills = ['React Native', 'Java', 'QA Automation', 'Kubernetes'];
    epic.dependencyIds.push('dep-identity-sdk');
  }

  dataset.workItems.push(
    {
      id: 'PDS-117660',
      title: 'Deploy POFC mobile services to Kubernetes',
      description: 'Create the release pipeline and production deployment configuration for mobile services.',
      type: 'TASK',
      priority: 'CRITICAL',
      estimateHours: 48,
      remainingHours: 48,
      requiredSkills: ['Kubernetes', 'CI/CD'],
      assignedEmployeeId: 'resource-f',
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(28),
      status: 'BLOCKED',
      dependencyIds: ['dep-identity-sdk']
    },
    {
      id: 'PDS-117662',
      title: 'Prototype responsive account dashboard',
      description: 'Validate the mobile layout and accessibility behavior before production implementation.',
      type: 'STORY',
      priority: 'MEDIUM',
      estimateHours: 24,
      remainingHours: 6,
      requiredSkills: ['React', 'TypeScript'],
      assignedEmployeeId: 'resource-e',
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      isCarryOver: true,
      targetDate: dateAfterDays(24),
      status: 'IN_PROGRESS',
      dependencyIds: []
    },
    {
      id: 'PDS-117664',
      title: 'POFC mobile logging and telemetry setup',
      description: 'Instrument mobile API calls and deployment health signals.',
      type: 'TASK',
      priority: 'HIGH',
      estimateHours: 32,
      remainingHours: 0,
      requiredSkills: ['Java', 'Kubernetes'],
      assignedEmployeeId: 'resource-f',
      parentWorkItemId: 'PDS-117632',
      sprintName: 'Sprint 42',
      targetDate: dateAfterDays(21),
      status: 'DONE',
      dependencyIds: []
    }
  );

  return dataset;
})();
