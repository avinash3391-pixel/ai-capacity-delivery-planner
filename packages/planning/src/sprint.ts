import type { PlanningDataset, WorkItem } from '@planner/domain';
import { assessSkillFeasibility } from './allocation.js';
import { calendarFor, workingDaysBetween } from './calendar.js';
import { calculateTeamCapacity, isOpenWork, resolveAssessmentWindow } from './capacity.js';
import { addDays, maxDate, roundHours } from './dates.js';
import { estimateEffort, type EffortQuery } from './estimation.js';
import { buildSchedule } from './scheduler.js';

export type SprintEstimateQuantile = 'p25' | 'p50' | 'p75';

export interface SprintQuantileEstimate {
  requiredHours: number;
  completionDate?: string;
  requiredWorkingDays?: number;
  availableCapacityHours: number;
  skillShortfallHours: number;
  withinSprint: boolean;
}

export interface SprintEstimate {
  sprintName: string;
  startDate: string;
  endDate: string;
  scheduleStartDate: string;
  sprintWorkingDays: number;
  workItemCount: number;
  configuredRemainingHours: number;
  status: 'OK' | 'INSUFFICIENT_HISTORY';
  calibration: 'CALIBRATED' | 'UNCALIBRATED';
  estimates: Record<SprintEstimateQuantile, SprintQuantileEstimate>;
  evidence: {
    workItemId: string;
    title: string;
    status: 'OK' | 'INSUFFICIENT_HISTORY';
    sampleSize: number;
    p25Hours?: number;
    p50Hours?: number;
    p75Hours?: number;
  }[];
  assumptions: string[];
}

interface ItemEstimate {
  item: WorkItem;
  p25Hours: number;
  p50Hours: number;
  p75Hours: number;
}

function estimateItem(dataset: PlanningDataset, item: WorkItem): ItemEstimate {
  const query: EffortQuery = {
    title: item.title,
    requiredSkills: item.requiredSkills,
    estimateHours: item.remainingHours
  };
  const estimate = estimateEffort(dataset, query);
  return {
    item,
    p25Hours: estimate.p25Hours ?? item.remainingHours,
    p50Hours: estimate.p50Hours ?? item.remainingHours,
    p75Hours: estimate.p75Hours ?? item.remainingHours
  };
}

function quantileEstimate(
  dataset: PlanningDataset,
  sprintStartDate: string,
  sprintEndDate: string,
  itemEstimates: ItemEstimate[],
  quantile: SprintEstimateQuantile
): SprintQuantileEstimate {
  const key = `${quantile}Hours` as const;
  const syntheticEpicId = `SPRINT_ESTIMATE:${encodeURIComponent(dataset.currentSprintName ?? '')}:${quantile}`;
  const effortById = new Map(itemEstimates.map((entry) => [entry.item.id, entry[key]]));
  const scaled: PlanningDataset = {
    ...dataset,
    workItems: dataset.workItems.map((item) => ({
      ...item,
      ...(effortById.has(item.id)
        ? {
            parentWorkItemId: syntheticEpicId,
            remainingHours: roundHours(effortById.get(item.id) ?? item.remainingHours)
          }
        : {})
    }))
  };
  const staffingWindow = resolveAssessmentWindow(
    { ...scaled, asOfDate: sprintStartDate },
    addDays(sprintStartDate, 120)
  );
  const teamCapacity = calculateTeamCapacity(scaled, syntheticEpicId, staffingWindow);
  const staffing = assessSkillFeasibility(scaled, teamCapacity);
  const schedule = buildSchedule(scaled, syntheticEpicId, sprintStartDate, staffing);
  const completionDate = schedule.completionDate;
  const calendar = calendarFor(dataset);
  const requiredWorkingDays = completionDate
    ? workingDaysBetween(sprintStartDate, completionDate, calendar).length
    : undefined;
  return {
    requiredHours: roundHours(itemEstimates.reduce((total, entry) => total + entry[key], 0)),
    completionDate,
    requiredWorkingDays,
    availableCapacityHours: teamCapacity.totals.availableForEpicHours,
    skillShortfallHours: staffing.shortfallHours,
    withinSprint: completionDate !== undefined && completionDate <= sprintEndDate
  };
}

/** Estimates a sprint from similar-work effort and then schedules each range through skill-aware daily capacity. */
export function estimateSprint(dataset: PlanningDataset, sprintName: string): SprintEstimate {
  const sprint = (dataset.sprints ?? []).find((entry) => entry.name === sprintName);
  if (!sprint) throw new Error(`Unknown sprint ${sprintName}.`);
  const items = dataset.workItems.filter((item) => isOpenWork(item) && item.sprintName === sprintName);
  if (!items.length) throw new Error(`Sprint ${sprintName} has no open work items.`);
  const scheduleStartDate = maxDate(sprint.startDate, dataset.asOfDate) ?? sprint.startDate;
  const itemEstimates = items.map((item) => estimateItem(dataset, item));
  const itemEvidence = itemEstimates.map(({ item }) => {
    const estimate = estimateEffort(dataset, {
      title: item.title,
      requiredSkills: item.requiredSkills,
      estimateHours: item.remainingHours
    });
    return {
      workItemId: item.id,
      title: item.title,
      status: estimate.status,
      sampleSize: estimate.sampleSize,
      p25Hours: estimate.p25Hours,
      p50Hours: estimate.p50Hours,
      p75Hours: estimate.p75Hours
    };
  });
  const estimates = Object.fromEntries(
    (['p25', 'p50', 'p75'] as const).map((quantile) => [
      quantile,
      quantileEstimate(dataset, scheduleStartDate, sprint.endDate, itemEstimates, quantile)
    ])
  ) as Record<SprintEstimateQuantile, SprintQuantileEstimate>;
  const status = itemEvidence.every((entry) => entry.status === 'OK') ? 'OK' : 'INSUFFICIENT_HISTORY';
  return {
    sprintName,
    startDate: sprint.startDate,
    endDate: sprint.endDate,
    scheduleStartDate,
    sprintWorkingDays: workingDaysBetween(sprint.startDate, sprint.endDate, calendarFor(dataset)).length,
    workItemCount: items.length,
    configuredRemainingHours: roundHours(items.reduce((total, item) => total + item.remainingHours, 0)),
    status,
    calibration: status === 'OK' ? 'CALIBRATED' : 'UNCALIBRATED',
    estimates,
    evidence: itemEvidence,
    assumptions: [
      'P25/P50/P75 item effort comes from similar completed title and skill history when at least three records match.',
      'Each effort range is scheduled through qualified-person capacity, assignments, dependencies, leave and other committed work.',
      'Items without sufficient similar history retain configured remaining hours and keep the sprint estimate uncalibrated.'
    ]
  };
}
