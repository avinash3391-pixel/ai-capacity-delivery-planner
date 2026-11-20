import type { DeliveryPlan } from './types.js';

export type AssessmentVerdict = 'FEASIBLE' | 'AT_RISK' | 'NOT_FEASIBLE' | 'NOT_ENOUGH_DATA';
export type ValidationSeverity = 'ERROR' | 'WARNING';
export type SourceFreshness = 'CURRENT' | 'STALE' | 'UNKNOWN';

export interface ValidationIssue {
  code:
    | 'MISSING_AS_OF_DATE'
    | 'MISSING_PLANNING_WINDOW'
    | 'INVALID_PLANNING_WINDOW'
    | 'STALE_CONFIGURED_TARGET'
    | 'STALE_REQUESTED_TARGET'
    | 'STALE_SOURCE_DATA'
    | 'TARGET_OUTSIDE_PLANNING_WINDOW'
    | 'DATE_LEVEL_CAPACITY_REQUIRED'
    | 'MISSING_DEPENDENCY'
    | 'MISSING_WORK_ITEM'
    | 'INCONSISTENT_EPIC_EFFORT'
    | 'UNSUPPORTED_FORECAST';
  severity: ValidationSeverity;
  message: string;
  source?: string;
}

export interface DateEvidence {
  asOfDate?: string;
  requestedTargetDate?: string;
  configuredTargetDate?: string;
  planningWindow?: {
    startDate: string;
    endDate: string;
  };
  isConfiguredTargetStale: boolean;
  isRequestedTargetStale: boolean;
}

export interface CapacityEvidence {
  scope: 'TEAM_PLANNING_WINDOW';
  teamName: string;
  periodStart?: string;
  periodEnd?: string;
  grossHours: number;
  unavailableHours: number;
  committedHours: number;
  availableHours: number;
  requiredHours: number;
  gapHours: number;
  formula: string;
}

export interface SourceEvidence {
  source: 'MOCK' | 'REAL' | 'JIRA' | 'WORKDAY' | 'AHA';
  refreshedAt?: string;
  freshness: SourceFreshness;
}

export interface AssessmentEvidence {
  epicId: string;
  requestedTargetDate?: string;
  plan: DeliveryPlan;
  dates: DateEvidence;
  capacity: CapacityEvidence;
  issues: ValidationIssue[];
  sources: SourceEvidence[];
  limitations: string[];
}

export interface ValidatedAssessment {
  verdict: AssessmentVerdict;
  reason: string;
  evidence: AssessmentEvidence;
}
