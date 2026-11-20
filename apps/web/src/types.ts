/** Minimal response shapes used by the dashboard (the API returns the full engine objects). */
export interface Assessment {
  verdict: 'FEASIBLE' | 'AT_RISK' | 'NOT_FEASIBLE' | 'NOT_ENOUGH_DATA';
  reason: string;
  evidence: {
    dates: { asOfDate?: string; configuredTargetDate?: string };
    capacity: {
      formula: string;
      requiredHours: number;
      availableHours: number;
      skillShortfallHours: number;
      gapHours: number;
    };
    schedule: {
      earliestCompletionDate?: string;
      criticalPath: string[];
      meetsTarget: boolean;
      forecast?: { status: string; p50?: string; p85?: string; calibration: string; historySampleSize: number };
    };
    issues: { severity: string; message: string }[];
    plan: {
      targetDate: string;
      healthScore: number;
      recommendations: { id: string; title: string; impact: string; tradeOff: string }[];
      recoveryPlan?: { recommendationIds: string[]; meetsTarget: boolean };
      risks: { code: string; severity: 'HIGH' | 'MEDIUM' | 'LOW'; message: string }[];
      feasibility: {
        groups: {
          key: string;
          demandHours: number;
          shortfallHours: number;
          qualifiedPeople: { employeeName: string; allocatedHours: number; supplyHours: number }[];
        }[];
      };
    };
  };
}

export interface CapacityResponse {
  equation: string;
  team: {
    people: {
      employeeId: string;
      employeeName: string;
      role: string;
      grossHours: number;
      leaveHours: number;
      holidayHours: number;
      overheadHours: number;
      otherAssignedHours: number;
      availableForEpicHours: number;
    }[];
  };
}

export interface ScheduleResponse {
  completionDate?: string;
  criticalPath: string[];
  items: {
    workItemId: string;
    employeeName?: string;
    startDate?: string;
    finishDate?: string;
    waitingOn: string[];
    isLate: boolean;
    isEpicWork: boolean;
  }[];
}

export interface DependencyResponse {
  id: string;
  name: string;
  ownerTeam: string;
  requiredDate: string;
  forecastDate: string;
  status: string;
  affectedWorkItemIds: string[];
}

export interface ScenarioComparison {
  operations: string[];
  baseline: { completionDate?: string; shortfallHours: number; meetsTarget: boolean; highRisks: number };
  scenario: { completionDate?: string; shortfallHours: number; meetsTarget: boolean; highRisks: number };
  completionShiftDays?: number;
}

export interface AssistantReply {
  text: string;
  threadId: string;
  pendingApproval?: { summary: string };
}

export const verdictLabel: Record<Assessment['verdict'], string> = {
  FEASIBLE: 'Feasible',
  AT_RISK: 'At risk',
  NOT_FEASIBLE: 'Not feasible',
  NOT_ENOUGH_DATA: 'Not enough current data'
};

export function formatDate(date?: string): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return date ?? 'not calculable';
  const human = new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(new Date(`${date}T00:00:00Z`));
  return `${human} (${date})`;
}
