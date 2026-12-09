/** Minimal response shapes used by the dashboard (the API returns the full engine objects). */
export interface Assessment {
  verdict: 'FEASIBLE' | 'AT_RISK' | 'NOT_FEASIBLE' | 'NOT_ENOUGH_DATA';
  reason: string;
  evidence: {
    epicId: string;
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
    window: { startDate: string; endDate: string; workingDays: number; hoursPerWorkday: number };
    people: {
      employeeId: string;
      employeeName: string;
      role: string;
      grossHours: number;
      leaveHours: number;
      holidayHours: number;
      overheadHours: number;
      otherAssignedHours: number;
      netCapacityHours: number;
      epicAssignedHours: number;
      availableForEpicHours: number;
      overallocatedHours: number;
    }[];
    totals: {
      grossHours: number;
      leaveHours: number;
      overheadHours: number;
      otherAssignedHours: number;
      netCapacityHours: number;
      availableForEpicHours: number;
    };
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
  intent?: string;
  routedBy?: string;
  usedModel?: boolean;
  issues?: string[];
  verdict?: string;
  missingInputs?: {
    name: string;
    label: string;
    type: 'date' | 'number' | 'text';
    required: boolean;
    subjectId?: string;
    currentValue?: string | number;
  }[];
  pendingApproval?: { summary: string };
  presentation?: ReplyPresentation;
  edit?: ReplyEdit;
}

export type ReplyTone = 'neutral' | 'positive' | 'warning' | 'danger';

/** A planner-only manager edit; the API validates every field again before saving. */
export interface ManagerActionRequest {
  kind: string;
  [field: string]: unknown;
}

export interface ReplyTableCell {
  text: string;
  jiraKey?: string;
  url?: string;
  action?: { label: string; request: ManagerActionRequest; destructive?: boolean };
}

export interface ReplyTable {
  title: string;
  columns: string[];
  rows: ReplyTableCell[][];
}

export type ReplyChart =
  | { kind: 'bar'; title: string; unit: string; points: { label: string; value: number; tone?: ReplyTone }[] }
  | { kind: 'stacked'; title: string; unit: string; series: string[]; rows: { label: string; values: number[] }[] }
  | { kind: 'gauge'; title: string; value: number; max: number; unit: string; tone?: ReplyTone };

export interface ReplyFormField {
  name: string;
  label: string;
  type: 'date' | 'number' | 'text' | 'choice';
  required?: boolean;
  value?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  choices?: { value: string; label: string }[];
}

export interface ReplyForm {
  id: string;
  title: string;
  description?: string;
  submitLabel: string;
  kind: string;
  fixed?: Record<string, string>;
  fields: ReplyFormField[];
}

export interface ReplyPresentation {
  title?: string;
  status?: { label: string; detail?: string; tone?: ReplyTone };
  freshness?: { label: string; detail?: string };
  kpis?: { label: string; value: string; detail?: string; tone?: ReplyTone }[];
  charts?: ReplyChart[];
  tables?: ReplyTable[];
  forms?: ReplyForm[];
  note?: string;
}

export interface ReplyEdit {
  summary: string;
  undoToken?: string;
  undone?: boolean;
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
