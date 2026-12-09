import { z } from 'zod';

export const isoDateSchema = z.iso.date();
export const isoDateTimeSchema = z.iso.datetime({ offset: true });
export const targetDateSchema = z.union([isoDateSchema, z.literal('unknown')]);

export const prioritySchema = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
export const workStatusSchema = z.enum(['NOT_STARTED', 'IN_PROGRESS', 'BLOCKED', 'DONE']);
export const skillLevelSchema = z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT']);
export const skillSourceSchema = z.enum([
  'WORKDAY',
  'PROJECT_HISTORY',
  'JIRA_HISTORY',
  'MANAGER_VALIDATED',
  'SELF_DECLARED',
  'SIMULATED'
]);
export const recordKindSchema = z.enum(['ACTUAL', 'CONFIGURED', 'SIMULATED', 'ILLUSTRATIVE']);
export const sourceSystemSchema = z.enum([
  'MOCK',
  'JIRA',
  'WORKDAY',
  'AHA',
  'GRAPH',
  'CONFLUENCE',
  'SHAREPOINT',
  'REPOSITORY',
  'CONFIG',
  'SCENARIO'
]);

export const sourceMetadataSchema = z.object({
  system: sourceSystemSchema,
  recordId: z.string().optional(),
  retrievedAt: isoDateTimeSchema.optional(),
  kind: recordKindSchema.optional()
});

const orderedRange = <T extends { startDate: string; endDate: string }>(range: T) => range.startDate <= range.endDate;

export const skillProfileSchema = z.object({
  name: z.string().trim().min(1),
  level: skillLevelSchema,
  yearsExperience: z.number().nonnegative(),
  source: skillSourceSchema,
  lastUsedDate: isoDateSchema.optional(),
  validatedDate: isoDateSchema.optional(),
  evidence: z.array(z.string()).optional()
});

export const leavePeriodSchema = z
  .object({
    id: z.string().min(1).optional(),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    kind: z.enum(['APPROVED', 'TENTATIVE', 'SIMULATED', 'MANAGER', 'ILLUSTRATIVE']).optional(),
    hoursPerDay: z.number().positive().max(24).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    source: sourceMetadataSchema.optional()
  })
  .refine(orderedRange, { message: 'Leave startDate must not be after endDate.' });

/** Hours of non-work-item obligations, such as a support rota. Tracked work items must not be repeated here. */
export const commitmentSchema = z
  .object({
    id: z.string().min(1),
    description: z.string().min(1),
    hours: z.number().nonnegative(),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    source: sourceMetadataSchema.optional()
  })
  .refine(orderedRange, { message: 'Commitment startDate must not be after endDate.' });

export const employeeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  teamId: z.string().min(1),
  role: z.string().min(1),
  skills: z.array(skillProfileSchema),
  fte: z.number().positive().max(1).optional(),
  location: z.string().optional(),
  timeZone: z.string().optional(),
  activeFrom: isoDateSchema.optional(),
  activeTo: isoDateSchema.optional(),
  recurringOverheadHoursPerDay: z.number().nonnegative().max(24).optional(),
  commitments: z.array(commitmentSchema).optional(),
  leavePeriods: z.array(leavePeriodSchema).optional(),
  /** Aggregate window figures supplied by a source such as Workday; when present they replace calendar calculation. */
  capacityHours: z.number().nonnegative().optional(),
  unavailableHours: z.number().nonnegative().optional(),
  committedHours: z.number().nonnegative().optional(),
  managerId: z.string().optional(),
  /** Identity crosswalk: the same person in Jira, Entra ID and email. */
  externalIds: z
    .object({ jira: z.string().optional(), entra: z.string().optional(), email: z.string().optional() })
    .optional(),
  source: sourceMetadataSchema.optional()
});

export const holidaySchema = z.object({
  date: isoDateSchema,
  name: z.string().min(1),
  locations: z.array(z.string()).optional(),
  kind: z.enum(['PUBLIC', 'COMPANY', 'ILLUSTRATIVE']).optional()
});

export const workItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  type: z.enum(['INITIATIVE', 'EPIC', 'STORY', 'TASK', 'BUG']),
  priority: prioritySchema,
  estimateHours: z.number().nonnegative(),
  remainingHours: z.number().nonnegative(),
  requiredSkills: z.array(z.string()),
  assignedEmployeeId: z.string().optional(),
  assigneeName: z.string().optional(),
  parentWorkItemId: z.string().optional(),
  sprintName: z.string().optional(),
  statusName: z.string().optional(),
  fixVersions: z.array(z.string()).optional(),
  labels: z.array(z.string()).optional(),
  isCarryOver: z.boolean().optional(),
  carryOverCount: z.number().int().nonnegative().optional(),
  storyPoints: z.number().nonnegative().optional(),
  targetDate: targetDateSchema,
  status: workStatusSchema,
  dependencyIds: z.array(z.string()),
  blockedByWorkItemIds: z.array(z.string()).optional(),
  deferredTo: z.string().optional(),
  createdDate: isoDateSchema.optional(),
  startedDate: isoDateSchema.optional(),
  completedDate: isoDateSchema.optional(),
  statusChangedDate: isoDateSchema.optional(),
  source: sourceMetadataSchema.optional()
});

export const dependencySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ownerTeam: z.string().min(1),
  requiredDate: targetDateSchema,
  forecastDate: targetDateSchema,
  status: z.enum(['ON_TRACK', 'AT_RISK', 'LATE', 'DONE']),
  source: sourceMetadataSchema.optional()
});

export const portfolioItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  priority: prioritySchema.optional(),
  jiraIssueId: z.string().optional(),
  targetDate: isoDateSchema.optional(),
  source: sourceMetadataSchema.optional()
});

export const planningWindowSchema = z
  .object({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    hoursPerWorkday: z.number().positive().max(24),
    workdaysPerWeek: z.number().int().min(1).max(7),
    capacityGranularity: z.enum(['AGGREGATE', 'DAILY', 'WEEKLY'])
  })
  .refine(orderedRange, { message: 'Planning window startDate must not be after endDate.' });

export const sprintSchema = z
  .object({
    name: z.string().min(1),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    state: z.enum(['FUTURE', 'ACTIVE', 'CLOSED']),
    committedHours: z.number().nonnegative().optional(),
    completedHours: z.number().nonnegative().optional(),
    carriedOverHours: z.number().nonnegative().optional()
  })
  .refine(orderedRange, { message: 'Sprint startDate must not be after endDate.' });

export const completedWorkRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  type: z.enum(['STORY', 'TASK', 'BUG']),
  requiredSkills: z.array(z.string()),
  estimateHours: z.number().positive(),
  actualHours: z.number().positive(),
  startedDate: isoDateSchema,
  completedDate: isoDateSchema,
  assignedEmployeeId: z.string().optional(),
  sprintName: z.string().optional()
});

export const planningDatasetSchema = z.object({
  teamId: z.string().min(1),
  teamName: z.string().min(1),
  currentSprintName: z.string().optional(),
  asOfDate: isoDateSchema.optional(),
  planningWindow: planningWindowSchema.optional(),
  sourceTimestamps: z
    .object({
      jira: isoDateTimeSchema.optional(),
      workday: isoDateTimeSchema.optional(),
      aha: isoDateTimeSchema.optional(),
      graph: isoDateTimeSchema.optional(),
      mock: isoDateTimeSchema.optional()
    })
    .optional(),
  holidays: z.array(holidaySchema).optional(),
  sprints: z.array(sprintSchema).optional(),
  history: z.array(completedWorkRecordSchema).optional(),
  employees: z.array(employeeSchema),
  workItems: z.array(workItemSchema),
  dependencies: z.array(dependencySchema),
  portfolioItems: z.array(portfolioItemSchema).optional(),
  leaveScheduleAvailable: z.boolean().optional(),
  /** Set when an aggregate source (for example Workday committedHours) already includes Jira-tracked work. */
  aggregateCommitmentsIncludeTrackedWork: z.boolean().optional(),
  /** Team-level average meeting hours per working day (aggregated free/busy, no meeting details). */
  teamMeetingLoadHoursPerDay: z.number().nonnegative().max(24).optional(),
  sourceHealth: z
    .record(
      z.string(),
      z.object({
        status: z.enum(['OK', 'DEGRADED', 'DOWN']),
        message: z.string().optional(),
        checkedAt: isoDateTimeSchema.optional()
      })
    )
    .optional(),
  dataSource: z.enum(['MOCK', 'REAL', 'HYBRID']).optional()
});

const temporarySkillSchema = skillProfileSchema.pick({ name: true, level: true });

export const scenarioOperationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DEFER_WORK'), workItemId: z.string().min(1), release: z.string().optional() }),
  z.object({ kind: z.literal('REASSIGN_WORK'), workItemId: z.string().min(1), employeeId: z.string().min(1) }),
  z.object({
    kind: z.literal('ADD_LEAVE'),
    employeeId: z.string().min(1),
    startDate: isoDateSchema,
    endDate: isoDateSchema
  }),
  z.object({ kind: z.literal('REMOVE_PERSON'), employeeId: z.string().min(1) }),
  z.object({
    kind: z.literal('ADD_WORK'),
    count: z.number().int().min(1).max(50),
    hoursEach: z.number().positive().max(400),
    requiredSkills: z.array(z.string().min(1)).default([]),
    priority: prioritySchema.default('HIGH'),
    parentWorkItemId: z.string().optional()
  }),
  z.object({
    kind: z.literal('SHIFT_DEPENDENCY'),
    dependencyId: z.string().min(1),
    days: z.number().int().min(-365).max(365)
  }),
  z.object({ kind: z.literal('SET_TARGET'), workItemId: z.string().min(1), date: isoDateSchema }),
  z.object({
    kind: z.literal('REDUCE_SCOPE'),
    parentWorkItemId: z.string().min(1),
    percent: z.number().min(1).max(100),
    maxPriority: prioritySchema.default('MEDIUM')
  }),
  z.object({
    kind: z.literal('ADD_TEMPORARY_CAPACITY'),
    name: z.string().min(1),
    skills: z.array(temporarySkillSchema).min(1),
    hoursPerDay: z.number().positive().max(12).default(8),
    startDate: isoDateSchema,
    endDate: isoDateSchema
  }),
  z.object({
    kind: z.literal('CHANGE_ESTIMATE'),
    workItemId: z.string().min(1),
    remainingHours: z.number().nonnegative().max(2000)
  })
]);

export const scenarioSchema = z.object({
  name: z.string().min(1).max(120),
  operations: z.array(scenarioOperationSchema).min(1).max(25)
});

const overrideReason = z.string().trim().min(1).max(500);
const optionalReason = overrideReason.optional();
const employeeRef = z.string().trim().min(1).max(200);
const planningValues = {
  planningStartDate: isoDateSchema.optional(),
  planningEndDate: isoDateSchema.optional(),
  hoursPerWorkday: z.number().positive().max(24).optional(),
  workdaysPerWeek: z.number().int().min(1).max(7).optional(),
  targetWorkItemId: z.string().trim().min(1).max(200).optional(),
  targetDate: isoDateSchema.optional(),
  currentSprintName: z.string().trim().min(1).max(120).optional()
};

export const managerLeaveInputSchema = z
  .object({
    id: z.uuid().optional(),
    employeeId: employeeRef,
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    hoursPerDay: z.number().positive().max(24).optional(),
    reason: overrideReason
  })
  .refine(orderedRange, { message: 'Leave startDate must not be after endDate.' });

export const managerMembershipInputSchema = z.object({
  id: z.uuid().optional(),
  employeeId: employeeRef,
  action: z.enum(['INCLUDE', 'EXCLUDE']),
  reason: overrideReason
});

export const managerPlanningInputSchema = z
  .object({ ...planningValues, reason: overrideReason })
  .refine(
    (input) => Object.entries(input).some(([key, value]) => key !== 'reason' && value !== undefined),
    { message: 'At least one planning value must be supplied.' }
  )
  .refine(
    (input) =>
      !input.planningStartDate || !input.planningEndDate || input.planningStartDate <= input.planningEndDate,
    { message: 'Planning startDate must not be after endDate.' }
  )
  .refine((input) => Boolean(input.targetDate) === Boolean(input.targetWorkItemId), {
    message: 'targetWorkItemId and targetDate must be supplied together.'
  });

const managerEditOperations = [
  z.object({ kind: z.literal('INCLUDE_MEMBER'), employeeId: employeeRef, reason: optionalReason }),
  z.object({ kind: z.literal('EXCLUDE_MEMBER'), employeeId: employeeRef, reason: optionalReason }),
  z.object({ kind: z.literal('REVERT_MEMBER'), employeeId: employeeRef }),
  z.object({
    kind: z.literal('SAVE_LEAVE'),
    id: z.uuid().optional(),
    employeeId: employeeRef,
    startDate: isoDateSchema,
    endDate: isoDateSchema.optional(),
    hoursPerDay: z.number().positive().max(24).optional(),
    reason: optionalReason
  }),
  z.object({ kind: z.literal('REVOKE_LEAVE'), id: z.uuid() }),
  z.object({ kind: z.literal('SAVE_PLANNING'), ...planningValues, reason: optionalReason }),
  z.object({ kind: z.literal('REVERT_PLANNING') })
] as const;

/** Planner-only manager edits shared by the dashboard, chat, Teams and Copilot. */
export const managerEditOperationSchema = z.discriminatedUnion('kind', [...managerEditOperations]);

export const managerActionSchema = z.discriminatedUnion('kind', [
  ...managerEditOperations,
  z.object({ kind: z.literal('UNDO'), token: z.uuid() })
]);

const numericActionFields = new Set(['hoursPerDay', 'hoursPerWorkday', 'workdaysPerWeek']);

/** Forms and Adaptive Cards submit strings, and a blank field means the value was not supplied. */
export function parseManagerAction(raw: unknown): z.infer<typeof managerActionSchema> {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const values = Object.entries(source).flatMap(([key, value]) => {
    if (value === undefined || value === null) return [];
    if (typeof value !== 'string') return [[key, value] as const];
    const trimmed = value.trim();
    if (!trimmed) return [];
    return [[key, numericActionFields.has(key) ? Number(trimmed) : trimmed] as const];
  });
  return managerActionSchema.parse(Object.fromEntries(values));
}
