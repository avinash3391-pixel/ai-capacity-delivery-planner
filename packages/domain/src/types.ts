export type Priority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type WorkStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'BLOCKED' | 'DONE';
export type SkillLevel = 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT';

export interface SkillProfile {
  name: string;
  level: SkillLevel;
  yearsExperience: number;
  source: 'WORKDAY' | 'PROJECT_HISTORY' | 'JIRA_HISTORY' | 'MANAGER_VALIDATED' | 'SELF_DECLARED';
}

export interface Employee {
  id: string;
  name: string;
  teamId: string;
  role: string;
  skills: SkillProfile[];
  capacityHours: number;
  unavailableHours: number;
  committedHours: number;
  leavePeriods?: LeavePeriod[];
}

export interface LeavePeriod {
  startDate: string;
  endDate: string;
}

export interface WorkItem {
  id: string;
  title: string;
  description?: string;
  type: 'INITIATIVE' | 'EPIC' | 'STORY' | 'TASK' | 'BUG';
  priority: Priority;
  estimateHours: number;
  remainingHours: number;
  requiredSkills: string[];
  assignedEmployeeId?: string;
  assigneeName?: string;
  parentWorkItemId?: string;
  sprintName?: string;
  isCarryOver?: boolean;
  targetDate: string;
  status: WorkStatus;
  dependencyIds: string[];
}

export interface Dependency {
  id: string;
  name: string;
  ownerTeam: string;
  requiredDate: string;
  forecastDate: string;
  status: 'ON_TRACK' | 'AT_RISK' | 'LATE' | 'DONE';
}

export interface PortfolioItem {
  id: string;
  name: string;
  priority?: Priority;
  jiraIssueId?: string;
  targetDate?: string;
}

export interface PlanningDataset {
  teamId: string;
  teamName: string;
  currentSprintName?: string;
  asOfDate?: string;
  planningWindow?: {
    startDate: string;
    endDate: string;
    hoursPerWorkday: number;
    workdaysPerWeek: number;
    capacityGranularity: 'AGGREGATE' | 'DAILY' | 'WEEKLY';
  };
  sourceTimestamps?: {
    jira?: string;
    workday?: string;
    aha?: string;
    mock?: string;
  };
  employees: Employee[];
  workItems: WorkItem[];
  dependencies: Dependency[];
  portfolioItems?: PortfolioItem[];
  leaveScheduleAvailable?: boolean;
  dataSource?: 'MOCK' | 'REAL';
}

export interface CapacitySummary {
  totalCapacityHours: number;
  unavailableHours: number;
  committedHours: number;
  availableHours: number;
  requiredHours: number;
  capacityGapHours: number;
}

export interface SkillCandidate {
  employeeId: string;
  employeeName: string;
  skill: string;
  level: SkillLevel;
  yearsExperience: number;
  availableHours: number;
  currentPriority?: Priority;
  currentWorkItemId?: string;
}

export interface Risk {
  code: 'CAPACITY_GAP' | 'SKILL_GAP' | 'DEPENDENCY_LATE' | 'SINGLE_POINT_OF_FAILURE' | 'DATA_QUALITY';
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  message: string;
  workItemId?: string;
  dependencyId?: string;
}

export interface DeliveryPlan {
  teamName: string;
  targetDate: string;
  healthScore: number;
  health: 'ON_TRACK' | 'WATCH' | 'AT_RISK';
  capacity: CapacitySummary;
  risks: Risk[];
  recommendations: Recommendation[];
}

export interface Recommendation {
  id: string;
  type: 'RESOURCE_SWAP' | 'SCOPE_CHANGE' | 'DEPENDENCY_ACTION' | 'DATE_CHANGE';
  title: string;
  rationale: string;
  impact: string;
  scoreDelta: number;
}
