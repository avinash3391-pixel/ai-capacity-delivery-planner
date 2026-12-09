# Planning engine

`@planner/planning` is pure, deterministic TypeScript with no I/O. It takes a validated `PlanningDataset` and produces every number, date, risk and verdict the planner shows. Everything here is covered by unit tests and golden evals.

## Canonical model (`@planner/domain`)

| Entity | Key fields |
| --- | --- |
| `PlanningDataset` | `teamId`, `teamName`, `asOfDate`, `planningWindow` (start, end, hours per workday, workdays per week, granularity `AGGREGATE`/`DAILY`/`WEEKLY`), `employees`, `workItems`, `dependencies`, `holidays`, `sprints`, `history`, `portfolioItems`, `sourceTimestamps`, `sourceHealth` (`OK`/`DEGRADED`/`DOWN` per source), `teamMeetingLoadHoursPerDay`, `dataSource` (`MOCK`/`REAL`). |
| `Employee` | Role, FTE or aggregate capacity, leave periods, commitments, skills (name, level, years, source, evidence), `managerId`, `externalIds` (`jira`, `entra`, `email`). |
| `WorkItem` | Type (`INITIATIVE`, `EPIC`, `STORY`, `TASK`, `BUG`), status, priority, remaining/estimate hours, story points, required skills, assignee, `parentWorkItemId`, `dependencyIds`, `blockedByWorkItemIds`, sprint, carry-over, target, start and completed dates, `deferredTo`. |
| `Dependency` | Owner team, `requiredDate`, `forecastDate`, status (`ON_TRACK`, `AT_RISK`, `LATE`, `DONE`). |
| `CompletedWorkRecord` | Estimate vs actual hours, skills, dates. Used for forecasting, estimation and skill evidence. |

All dates are ISO `YYYY-MM-DD` strings in UTC. Schemas are the single source of truth for both validation and types.

## Capacity

`calendar.ts` and `capacity.ts` compute per-person and team capacity for the planning window:

```text
gross hours     = working days × hours per workday × FTE   (weekends and team holidays excluded)
available hours = gross − leave − recurring overhead − commitments − other assigned work
```

- Recurring overhead defaults to the team's measured meeting load (`teamMeetingLoadHoursPerDay`) when Graph is enabled.
- People reported with aggregate capacity (Workday `capacityHours`) use `AGGREGATE` mode. If those commitments already include Jira-tracked work (`aggregateCommitmentsIncludeTrackedWork`), that work is not subtracted twice.
- `capacityEquation()` renders the reconcilable sentence shown to managers, for example *640 h gross − 40 h leave − 75 h recurring overhead − 40 h other assigned work = 485 h available*.
- Epic scope comes from `epicWorkItems()`: explicit `parentWorkItemId` links, or the whole dataset when no links exist (flagged as inferred).

This section describes the classic planner (`/classic`). The Relay planner uses its own shared calculation, `relay/capacity.ts` (working week, per-person hours and part-time days, team reserve to the nearest half hour, location holiday calendars, leave, and loans sized from the lent engineer's real day). See [relay.md](relay.md#capacity-rules).

## Skills

- Levels `BEGINNER < INTERMEDIATE < ADVANCED < EXPERT`. Sources include Workday, manager-validated and Jira history.
- `withHistorySkillEvidence()` adds evidence from completed work. Skills seen only in history are added at `BEGINNER`, never overstated.
- `findSkillCandidates()` ranks people by qualification, evidence confidence (`HIGH`/`MEDIUM`/`LOW`) and unallocated hours, with human-readable reasons. `resolveSkillMention()` maps free text ("react native", "RN") to a canonical skill.

## Skill-aware allocation

`allocation.ts` groups open epic work by required skill set and allocates the hours of qualified people, assignee first. Pooled capacity can look sufficient while one skill group is short. That is why the demo shows a 184 h pooled surplus but a **12 h React Native shortfall**: only Resource B qualifies.

## Scheduler

`scheduler.ts` simulates working days from the as-of date (horizon 120 days):

- Each person works ready items in target-date order, then priority.
- Items wait for dependency forecast dates and for blocking items.
- The result has per-item start and finish dates, waiting reasons, lateness, the **earliest calculable completion** and the **critical path** (the chain that sets that date).
- If something cannot be scheduled (no qualified person, missing data), the schedule says so rather than inventing a date.

## Forecast range (Monte Carlo)

`forecast.ts`:

1. Takes estimate-error ratios (actual ÷ estimate) from completed work; needs at least 6 records (`MIN_HISTORY_RECORDS`), otherwise `INSUFFICIENT_HISTORY`.
2. Resamples ratios for every remaining item (seeded `mulberry32`, seed `20261120`, 500 runs by default) and re-runs the scheduler for each run, reusing the capacity lookup.
3. Reports **P50 (typical)** and **P85 (cautious)** completion dates, plus incomplete runs.
4. Runs a rolling-origin backtest of the error model (at least 5 training records and 20 points, tolerance 0.1). The label stays `UNCALIBRATED` until P85 coverage is within tolerance, then becomes `BACKTESTED`.

Unschedulable plans short-circuit to `NOT_SCHEDULABLE`. Effort quantiles can come from the Python forecast service (`FEATURE_FORECAST_SERVICE`), with the TypeScript implementation as automatic fallback.

## Effort estimation

`estimateEffort()` finds similar completed work (lexical similarity, optionally blended with semantic similarity from the knowledge embeddings) and returns P25/P50/P75 hours with the matched records as evidence. With too little history it returns `INSUFFICIENT_HISTORY`.

## Sprint estimation

`estimateSprint()` selects open task-level work for a named sprint and combines historical estimation with the existing capacity schedule:

1. Match each item to completed work by title terms and canonical required skills.
2. Produce P25/P50/P75 effort when at least three similar records exist; otherwise retain configured remaining hours and mark the result `INSUFFICIENT_HISTORY` / `UNCALIBRATED`.
3. Allocate each effort range to qualified people, respecting assignments, leave, holidays, overhead, commitments and dependencies.
4. Schedule the allocated work day by day and report completion plus required working days for P25/P50/P75.

The system does **not** divide pooled sprint hours by headcount. Skill bottlenecks, serial dependencies and uneven individual capacity can make completion later than the simple arithmetic result. The UI exposes the method, evidence sample and fallback status for every work item.

## Scenarios (what-if)

Operations (`scenarioOperationSchema`): `DEFER_WORK`, `REASSIGN_WORK`, `ADD_LEAVE`, `REMOVE_PERSON`, `ADD_WORK`, `SHIFT_DEPENDENCY`, `SET_TARGET`, `REDUCE_SCOPE`, `CHANGE_ESTIMATE`, `ADD_TEMPORARY_CAPACITY`.

`compareScenario(dataset, operations, epicId?, targetDate?)` applies them to a copy of the dataset and returns baseline vs scenario: completion date, skill shortfall, high risks, whether the target is met, available and demand hours, and `completionShiftDays`. Invalid references raise `ScenarioError`, which tools surface as `INVALID_INPUT`.

## Risks

`risks.ts` produces rule-based risks with evidence ids:

`CAPACITY_GAP`, `SKILL_CAPACITY_GAP`, `SKILL_GAP`, `SINGLE_POINT_OF_FAILURE`, `OVERALLOCATION`, `HIGH_UTILIZATION` (≥ 95 %), `DEPENDENCY_LATE`, `BLOCKED_WORK`, `OVERDUE_WORK`, `MISSING_ESTIMATE`, `AGING_WORK` (open > 30 days), `REPEATED_CARRY_OVER`, `SCOPE_CREEP`, `LEAVE_CONFLICT`, `ASSIGNEE_SKILL_MISMATCH`, `MEETING_OVERLOAD` (> 30 % of the day), `SCHEDULE_SLIP`, `DATA_QUALITY`.

## Recommendations and recovery plan

`recommendations.ts` proposes `RESOURCE_SWAP`, `SCOPE_CHANGE`, `DEPENDENCY_ACTION`, `DATE_CHANGE`, `ADD_CAPACITY` and `SKILL_DEVELOPMENT` options. **Each option is evaluated through the scenario engine**: shortfall, high risks and completion are measured before and after, and every option states its trade-off. The **recovery plan** combines the best options and reports whether it resolves the shortfall and meets the target. Recommendations are read-only suggestions.

## Planning risk index

```text
index = 100 − (10 × HIGH + 3 × MEDIUM + 1 × LOW risks) − min(25, ceil(skill shortfall hours ÷ 20)), clamped to 0..100
```

It is a deterministic summary for comparing plans over time. **It is not a probability**, and every channel says so.

## Assessment and validation

`buildDeliveryPlan()` assembles capacity, feasibility, schedule, optional forecast, risks, recommendations and the recovery plan. `validateDeliveryAssessment()` (`response-validator.ts`) then decides the verdict and the reason before any text is written:

| Verdict | Meaning |
| --- | --- |
| `FEASIBLE` | The schedule meets the date with no blocking issues. |
| `AT_RISK` | The date is reachable only with action, or risks threaten it. Example: Dec 17 needs the recovery plan. |
| `NOT_FEASIBLE` | The capacity or skills in the requested period cannot cover the work. Example: Nov 30. |
| `NOT_ENOUGH_DATA` | A required input is missing or unreliable. Example: a missing dependency forecast. |

The validator distinguishes a **requested** target ("by Nov 30") from the **configured** target and from a **delivery forecast** ("when can we deliver?"). It reports validation issues by code:

`MISSING_AS_OF_DATE`, `MISSING_PLANNING_WINDOW`, `INVALID_PLANNING_WINDOW`, `TARGET_OUTSIDE_PLANNING_WINDOW`, `DATE_LEVEL_CAPACITY_REQUIRED`, `STALE_CONFIGURED_TARGET`, `STALE_REQUESTED_TARGET`, `STALE_SOURCE_DATA`, `SOURCE_UNAVAILABLE`, `INCONSISTENT_EPIC_EFFORT`, `INVALID_REFERENCE`, `MISSING_WORK_ITEM`, `MISSING_DEPENDENCY`, `MISSING_DEPENDENCY_FORECAST`, `UNSUPPORTED_FORECAST`.

`AGGREGATE` capacity can only answer for the window end. An earlier date needs `DAILY` or `WEEKLY` granularity; otherwise the answer is `NOT_ENOUGH_DATA` with `DATE_LEVEL_CAPACITY_REQUIRED`.

## Calibration (learning loop)

`calibration.ts`:

- `calibrationReport(predictions, outcomes)` compares recorded forecasts with observed completions. It counts only forecasts made on or before completion, and reports mean absolute error (days), bias (positive means work finished later than forecast), P50 and P85 coverage (observed shares), and error by horizon (0–14, 15–42, 43+ days).
- Status: `NO_OUTCOMES`, then `INSUFFICIENT_HISTORY` below 10 checked forecasts, then `WELL_CALIBRATED`, `OPTIMISTIC` (P85 coverage below 75 %, or bias above 3 days without ranges) or `PESSIMISTIC`.
- `observedEpicCompletion(dataset, epicId)` reports a completion only when the epic has explicitly linked work, all of it done, and every source healthy. Missing or degraded data is never mistaken for completion.

Predictions and outcomes are stored by the sync worker; see [data-platform.md](data-platform.md#learning-store).

## Demo truth (baseline mock, as of 2026-11-20)

| Question | Answer |
| --- | --- |
| Capacity | 640 h gross − 40 h leave − 75 h recurring overhead − 40 h other assigned work = **485 h available** |
| Demand | 301 h remaining; pooled surplus 184 h; **12 h React Native short** (only Resource B qualifies) |
| Earliest completion | **Dec 21, 2026**; critical path TASK-3 → TASK-4 |
| By Dec 17? | **AT RISK**; deferring TASK-3 brings completion to Dec 17 (shift −4 days) |
| By Nov 30? | **NOT FEASIBLE** |
| Forecast range | P50 2026-12-23, P85 2026-12-25, `UNCALIBRATED` (3 backtest points) |

Other fixtures: `enriched` is AT RISK, and escalating `dep-identity-sdk` gives Dec 22. `not-feasible` is NOT FEASIBLE (75 h short). `degraded` is NOT ENOUGH DATA (`MISSING_DEPENDENCY_FORECAST`). `red-team` carries prompt injections in PDS-117660's title and PDS-117662's description.
