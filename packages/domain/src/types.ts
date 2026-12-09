import type { z } from 'zod';
import type * as schemas from './schemas.js';

export type Priority = z.infer<typeof schemas.prioritySchema>;
export type WorkStatus = z.infer<typeof schemas.workStatusSchema>;
export type SkillLevel = z.infer<typeof schemas.skillLevelSchema>;
export type SkillSource = z.infer<typeof schemas.skillSourceSchema>;
export type SourceMetadata = z.infer<typeof schemas.sourceMetadataSchema>;
export type SkillProfile = z.infer<typeof schemas.skillProfileSchema>;
export type LeavePeriod = z.infer<typeof schemas.leavePeriodSchema>;
export type Commitment = z.infer<typeof schemas.commitmentSchema>;
export type Employee = z.infer<typeof schemas.employeeSchema>;
export type Holiday = z.infer<typeof schemas.holidaySchema>;
export type WorkItem = z.infer<typeof schemas.workItemSchema>;
export type Dependency = z.infer<typeof schemas.dependencySchema>;
export type PortfolioItem = z.infer<typeof schemas.portfolioItemSchema>;
export type PlanningWindow = z.infer<typeof schemas.planningWindowSchema>;
export type Sprint = z.infer<typeof schemas.sprintSchema>;
export type CompletedWorkRecord = z.infer<typeof schemas.completedWorkRecordSchema>;
export type PlanningDataset = z.infer<typeof schemas.planningDatasetSchema>;
export type ScenarioOperation = z.infer<typeof schemas.scenarioOperationSchema>;
export type ScenarioOperationInput = z.input<typeof schemas.scenarioOperationSchema>;
export type Scenario = z.infer<typeof schemas.scenarioSchema>;
export type ManagerEditOperation = z.infer<typeof schemas.managerEditOperationSchema>;
export type ManagerAction = z.infer<typeof schemas.managerActionSchema>;

export interface AssessmentWindow {
  startDate: string;
  endDate: string;
  workingDays: number;
  hoursPerWorkday: number;
}

export interface PersonCapacity {
  employeeId: string;
  employeeName: string;
  role: string;
  mode: 'CALENDAR' | 'AGGREGATE';
  workingDays: number;
  grossHours: number;
  holidayHours: number;
  leaveHours: number;
  overheadHours: number;
  commitmentHours: number;
  otherAssignedHours: number;
  epicAssignedHours: number;
  netCapacityHours: number;
  availableForEpicHours: number;
  overallocatedHours: number;
}

export interface TeamCapacity {
  epicId: string;
  window: AssessmentWindow;
  people: PersonCapacity[];
  totals: {
    grossHours: number;
    holidayHours: number;
    leaveHours: number;
    overheadHours: number;
    commitmentHours: number;
    otherAssignedHours: number;
    netCapacityHours: number;
    availableForEpicHours: number;
  };
  demandHours: number;
  pooledGapHours: number;
  assumptions: string[];
}

export interface CapacitySummary {
  totalCapacityHours: number;
  unavailableHours: number;
  committedHours: number;
  availableHours: number;
  requiredHours: number;
  capacityGapHours: number;
}

export interface WorkAllocation {
  workItemId: string;
  demandHours: number;
  allocations: { employeeId: string; employeeName: string; hours: number; isAssignee: boolean }[];
  unallocatedHours: number;
  qualifiedEmployeeIds: string[];
}

export interface SkillGroupFeasibility {
  key: string;
  skills: string[];
  demandHours: number;
  allocatedHours: number;
  shortfallHours: number;
  workItemIds: string[];
  qualifiedPeople: { employeeId: string; employeeName: string; supplyHours: number; allocatedHours: number }[];
}

export interface SkillFeasibility {
  minimumProficiency: SkillLevel;
  demandHours: number;
  allocatedHours: number;
  shortfallHours: number;
  groups: SkillGroupFeasibility[];
  items: WorkAllocation[];
  unusedCapacity: { employeeId: string; employeeName: string; hours: number; skills: string[] }[];
}

export interface ScheduledWorkItem {
  workItemId: string;
  employeeId?: string;
  employeeName?: string;
  isEpicWork: boolean;
  priority: Priority;
  targetDate: string;
  earliestStartDate: string;
  startDate?: string;
  finishDate?: string;
  scheduledHours: number;
  unscheduledHours: number;
  waitingOn: string[];
  isLate: boolean;
}

export interface DeliverySchedule {
  startDate: string;
  horizonEndDate: string;
  completionDate?: string;
  isComplete: boolean;
  items: ScheduledWorkItem[];
  criticalPath: string[];
  assumptions: string[];
}

export interface SkillCandidate {
  employeeId: string;
  employeeName: string;
  skill: string;
  level: SkillLevel;
  yearsExperience: number;
  source: SkillSource;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  qualifies: boolean;
  availableHours: number;
  currentPriority?: Priority;
  currentWorkItemId?: string;
  reasons: string[];
}

export type RiskCode =
  | 'CAPACITY_GAP'
  | 'SKILL_CAPACITY_GAP'
  | 'SKILL_GAP'
  | 'SINGLE_POINT_OF_FAILURE'
  | 'OVERALLOCATION'
  | 'HIGH_UTILIZATION'
  | 'DEPENDENCY_LATE'
  | 'BLOCKED_WORK'
  | 'OVERDUE_WORK'
  | 'MISSING_ESTIMATE'
  | 'AGING_WORK'
  | 'REPEATED_CARRY_OVER'
  | 'SCOPE_CREEP'
  | 'LEAVE_CONFLICT'
  | 'ASSIGNEE_SKILL_MISMATCH'
  | 'MEETING_OVERLOAD'
  | 'SCHEDULE_SLIP'
  | 'DATA_QUALITY';

export interface Risk {
  code: RiskCode;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  message: string;
  workItemId?: string;
  dependencyId?: string;
  workItemIds?: string[];
  employeeIds?: string[];
}

export interface RecommendationEffect {
  shortfallBeforeHours: number;
  shortfallAfterHours: number;
  highRisksBefore: number;
  highRisksAfter: number;
  completionBefore?: string;
  completionAfter?: string;
}

export interface Recommendation {
  id: string;
  type: 'RESOURCE_SWAP' | 'SCOPE_CHANGE' | 'DEPENDENCY_ACTION' | 'DATE_CHANGE' | 'ADD_CAPACITY' | 'SKILL_DEVELOPMENT';
  title: string;
  rationale: string;
  impact: string;
  tradeOff: string;
  operations: ScenarioOperation[];
  effect?: RecommendationEffect;
  evidence: string[];
}

export interface RecoveryPlan {
  recommendationIds: string[];
  operations: ScenarioOperation[];
  effect: RecommendationEffect;
  resolvesShortfall: boolean;
  meetsTarget: boolean;
}

export interface EstimateBacktest {
  points: number;
  coverageP85: number;
  calibrated: boolean;
}

export interface CompletionForecast {
  status: 'OK' | 'INSUFFICIENT_HISTORY' | 'NOT_SCHEDULABLE';
  method: 'MONTE_CARLO_ESTIMATE_ERROR';
  runs: number;
  seed: number;
  historySampleSize: number;
  p50?: string;
  p85?: string;
  incompleteRuns: number;
  calibration: 'UNCALIBRATED' | 'BACKTESTED';
  backtest: EstimateBacktest;
}

export interface EffortEstimate {
  status: 'OK' | 'INSUFFICIENT_HISTORY';
  method: 'SIMILAR_HISTORY';
  sampleSize: number;
  p25Hours?: number;
  p50Hours?: number;
  p75Hours?: number;
  evidence: { id: string; title: string; similarity: number; estimateHours: number; actualHours: number }[];
}

export interface ScenarioOutcomeSummary {
  completionDate?: string;
  shortfallHours: number;
  highRisks: number;
  meetsTarget: boolean;
  availableHours: number;
  demandHours: number;
}

export interface ScenarioComparison {
  operations: string[];
  baseline: ScenarioOutcomeSummary;
  scenario: ScenarioOutcomeSummary;
  completionShiftDays?: number;
}

export interface DeliveryPlan {
  teamName: string;
  epicId: string;
  targetDate: string;
  window: AssessmentWindow;
  healthScore: number;
  health: 'ON_TRACK' | 'WATCH' | 'AT_RISK';
  capacity: CapacitySummary;
  teamCapacity: TeamCapacity;
  feasibility: SkillFeasibility;
  schedule?: DeliverySchedule;
  forecast?: CompletionForecast;
  risks: Risk[];
  recommendations: Recommendation[];
  recoveryPlan?: RecoveryPlan;
}
