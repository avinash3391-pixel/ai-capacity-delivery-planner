import { ZodError } from 'zod';
import type { PlanningDatasetProvider } from '@planner/connectors';
import { ManagerEditError, type ManagerEditService } from '@planner/data';
import type { Employee, ManagerAction, ManagerEditOperation, PlanningDataset } from '@planner/domain';
import { buildDeliveryPlan, formatDisplayDate, formatHours, formatShortDate } from '@planner/planning';
import type { ManagerEditRequest } from './intent.js';
import {
  leaveForm,
  memberForm,
  type ReplyEdit,
  type ReplyForm,
  type ReplyKpi,
  type ReplyPresentation,
  type SpecialistOutput
} from './specialists.js';
import { canUse, type Principal } from './tools.js';

export interface LastEdit {
  undoToken: string;
  summary: string;
}

export interface ManagerEditContext {
  datasets: PlanningDatasetProvider;
  edits?: ManagerEditService;
  epicId: string;
  principal: Principal;
  lastEdit?: LastEdit | null;
}

export interface ManagerEditOutcome {
  output: SpecialistOutput;
  /** undefined keeps the thread's last edit; null clears it after an undo. */
  lastEdit?: LastEdit | null;
}

type Resolution = { action: ManagerAction } | { reply: SpecialistOutput };

const output = (canonical: string, extra: Partial<SpecialistOutput> = {}): SpecialistOutput => ({
  specialist: 'manager-edit',
  canonical,
  tools: [],
  rewritable: false,
  ...extra
});

const formReply = (canonical: string, form: ReplyForm, extra: Partial<ReplyPresentation> = {}): Resolution => ({
  reply: output(canonical, { presentation: { title: form.title, forms: [form], ...extra } })
});

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Exact name or id first, then partial names such as a first name. */
export function matchPeople(people: Employee[], phrase?: string): Employee[] {
  const wanted = phrase ? normalize(phrase) : '';
  if (!wanted) return [];
  const exact = people.filter(
    (employee) => normalize(employee.name) === wanted || employee.id.toLowerCase() === phrase?.trim().toLowerCase()
  );
  if (exact.length) return exact;
  return people.filter((employee) => {
    const name = normalize(employee.name);
    return name.includes(wanted) || wanted.includes(name);
  });
}

function choosePrompt(verb: string, teamName: string, person: string | undefined, matches: number): string {
  if (!person) return `Choose who to ${verb} the ${teamName} planning team.`;
  if (matches > 1) return `More than one person matches "${person}". Choose who to ${verb} the ${teamName} planning team.`;
  return `I couldn't find "${person}" in the people available for this change. Choose who to ${verb} the ${teamName} planning team.`;
}

function planningForm(dataset: PlanningDataset, epicId: string): ReplyForm {
  const window = dataset.planningWindow;
  const epic = dataset.workItems.find((item) => item.id === epicId);
  const current = (value?: string | number) => (value === undefined ? 'Not set' : `Current: ${value}`);
  return {
    id: 'save_planning',
    title: 'Edit planning inputs',
    description: 'Leave a field blank to keep its current value. Jira and Workday are not changed.',
    submitLabel: 'Save planning inputs',
    kind: 'SAVE_PLANNING',
    fixed: { targetWorkItemId: epicId },
    fields: [
      { name: 'planningStartDate', label: 'Development start date', type: 'date', placeholder: current(window?.startDate && formatShortDate(window.startDate)) },
      { name: 'planningEndDate', label: 'Development end date', type: 'date', placeholder: current(window?.endDate && formatShortDate(window.endDate)) },
      { name: 'hoursPerWorkday', label: 'Hours per workday', type: 'number', min: 0.5, max: 24, placeholder: current(window?.hoursPerWorkday) },
      { name: 'workdaysPerWeek', label: 'Workdays per week', type: 'number', min: 1, max: 7, placeholder: current(window?.workdaysPerWeek) },
      {
        name: 'targetDate',
        label: `Target date for ${epicId}`,
        type: 'date',
        placeholder: current(epic && epic.targetDate !== 'unknown' ? formatShortDate(epic.targetDate) : undefined)
      },
      {
        name: 'currentSprintName',
        label: 'Current sprint',
        type: 'choice',
        placeholder: current(dataset.currentSprintName),
        choices: (dataset.sprints ?? [])
          .filter((sprint) => sprint.state !== 'CLOSED')
          .map((sprint) => ({ value: sprint.name, label: `${sprint.name} (${sprint.state.toLowerCase()})` }))
      }
    ]
  };
}

async function resolve(ctx: ManagerEditContext & { edits: ManagerEditService }, dataset: PlanningDataset, request: ManagerEditRequest): Promise<Resolution> {
  const members = dataset.employees;
  switch (request.action) {
    case 'APPLY':
      return { reply: output('There is no change to apply.') };
    case 'UNDO':
      return ctx.lastEdit
        ? { action: { kind: 'UNDO', token: ctx.lastEdit.undoToken } }
        : { reply: output('There is no recent change in this conversation to undo. Review earlier changes in Team setup.') };
    case 'INCLUDE_MEMBER': {
      const candidates = (await ctx.edits.directory(dataset)).filter(
        (employee) => !members.some((member) => member.id === employee.id)
      );
      const matches = matchPeople(candidates, request.person);
      if (matches.length === 1) return { action: { kind: 'INCLUDE_MEMBER', employeeId: matches[0].id } };
      const already = matchPeople(members, request.person);
      if (!matches.length && already.length === 1)
        return { reply: output(`${already[0].name} is already in the ${dataset.teamName} planning team.`) };
      if (!candidates.length)
        return { reply: output('Everyone known to the connected sources is already in the planning team.') };
      return formReply(
        choosePrompt('add to', dataset.teamName, request.person, matches.length),
        memberForm('INCLUDE_MEMBER', matches.length > 1 ? matches : candidates, dataset.teamId)
      );
    }
    case 'EXCLUDE_MEMBER': {
      const matches = matchPeople(members, request.person);
      if (matches.length === 1) return { action: { kind: 'EXCLUDE_MEMBER', employeeId: matches[0].id } };
      if (!members.length) return { reply: output(`The ${dataset.teamName} planning team has no members to remove.`) };
      return formReply(
        choosePrompt('remove from', dataset.teamName, request.person, matches.length),
        memberForm('EXCLUDE_MEMBER', matches.length > 1 ? matches : members, dataset.teamId)
      );
    }
    case 'REVERT_MEMBER': {
      const directory = await ctx.edits.directory(dataset);
      const matches = matchPeople(directory, request.person);
      if (matches.length === 1) return { action: { kind: 'REVERT_MEMBER', employeeId: matches[0].id } };
      return formReply(
        'Choose whose planning-team change to revert; the source roster then applies again.',
        memberForm('REVERT_MEMBER', matches.length > 1 ? matches : directory, dataset.teamId)
      );
    }
    case 'SAVE_LEAVE': {
      const matches = matchPeople(members, request.person);
      const employee = matches.length === 1 ? matches[0] : undefined;
      if (employee && request.startDate)
        return {
          action: {
            kind: 'SAVE_LEAVE',
            employeeId: employee.id,
            startDate: request.startDate,
            endDate: request.endDate ?? request.startDate,
            ...(request.hoursPerDay !== undefined ? { hoursPerDay: request.hoursPerDay } : {})
          }
        };
      const prompt = !employee
        ? request.person
          ? `I couldn't identify "${request.person}" in the ${dataset.teamName} planning team. Choose the person and dates.`
          : 'Choose who is on leave and the dates.'
        : `Which dates is ${employee.name} on leave?`;
      return formReply(
        prompt,
        leaveForm(matches.length > 1 ? matches : members, {
          employeeId: employee?.id,
          startDate: request.startDate,
          endDate: request.endDate,
          hoursPerDay: request.hoursPerDay
        })
      );
    }
    case 'REVOKE_LEAVE': {
      const people = request.person ? matchPeople(members, request.person) : members;
      const leaves = people.flatMap((employee) =>
        (employee.leavePeriods ?? [])
          .filter((period) => period.kind === 'MANAGER' && period.id)
          .filter((period) => !request.date || (period.startDate <= request.date && period.endDate >= request.date))
          .map((period) => ({ employee, period, id: period.id as string }))
      );
      if (leaves.length === 1) return { action: { kind: 'REVOKE_LEAVE', id: leaves[0].id } };
      if (!leaves.length)
        return {
          reply: output(
            `There is no manager-reported leave${request.person ? ` for ${request.person}` : ''}${request.date ? ` on ${formatShortDate(request.date)}` : ''} to cancel. Leave that comes from Workday can only be changed in Workday.`
          )
        };
      return {
        reply: output('More than one manager-reported leave matches. Choose the one to cancel.', {
          presentation: {
            title: 'Manager-reported leave',
            tables: [
              {
                title: 'Manager-reported leave',
                columns: ['Member', 'From', 'To', 'Action'],
                rows: leaves.map(({ employee, period, id }) => [
                  { text: employee.name },
                  { text: formatShortDate(period.startDate) },
                  { text: formatShortDate(period.endDate) },
                  { text: 'Cancel', action: { label: `Cancel leave for ${employee.name}`, request: { kind: 'REVOKE_LEAVE', id }, destructive: true } }
                ])
              }
            ]
          }
        })
      };
    }
    case 'SAVE_PLANNING':
      if (!Object.keys(request.values).length)
        return formReply('Update the planning inputs the planner should use.', planningForm(dataset, ctx.epicId));
      return { action: { kind: 'SAVE_PLANNING', ...request.values } };
    case 'REVERT_PLANNING':
      return { action: { kind: 'REVERT_PLANNING' } };
  }
}

interface PlanSnapshot {
  members: number;
  available: number;
  completion?: string;
  shortfall: number;
}

function snapshot(dataset: PlanningDataset, epicId: string): PlanSnapshot | undefined {
  try {
    const plan = buildDeliveryPlan(dataset, epicId, { includeRecommendations: false });
    return {
      members: dataset.employees.length,
      available: plan.capacity.availableHours,
      completion: plan.schedule?.completionDate,
      shortfall: plan.feasibility.shortfallHours
    };
  } catch {
    return undefined;
  }
}

const change = (before: string, after: string) => (before === after ? after : `${before} \u2192 ${after}`);

function changeOutput(
  status: 'Saved' | 'Undone',
  summary: string,
  before: PlanSnapshot | undefined,
  after: PlanSnapshot | undefined,
  edit: ReplyEdit
): SpecialistOutput {
  const completion = (value?: string) => (value ? formatShortDate(value) : 'Not calculable');
  const kpis: ReplyKpi[] =
    before && after
      ? [
          { label: 'Team members', value: change(String(before.members), String(after.members)) },
          {
            label: 'Available for epic',
            value: change(formatHours(before.available), formatHours(after.available)),
            tone: after.available >= before.available ? 'positive' : 'warning'
          },
          {
            label: 'Earliest completion',
            value: change(completion(before.completion), completion(after.completion)),
            tone:
              before.completion && after.completion && after.completion > before.completion ? 'warning' : 'positive'
          },
          {
            label: 'Skill gap',
            value: change(formatHours(before.shortfall), formatHours(after.shortfall)),
            tone: after.shortfall > 0 ? 'danger' : 'positive'
          }
        ]
      : [];
  const lines = [
    `**${status} \u2014 ${summary}**`,
    ...(before && after
      ? [
          '',
          `- Team members: ${change(String(before.members), String(after.members))}`,
          `- Available for epic work: ${change(formatHours(before.available), formatHours(after.available))}`,
          `- Earliest completion: ${change(
            before.completion ? formatDisplayDate(before.completion) : 'not calculable',
            after.completion ? formatDisplayDate(after.completion) : 'not calculable'
          )}`,
          `- Skill shortfall: ${change(formatHours(before.shortfall), formatHours(after.shortfall))}`
        ]
      : []),
    '',
    status === 'Saved'
      ? 'Planner-only change: Jira and Workday are not changed. You can undo it for 24 hours.'
      : 'The previous planner values apply again.'
  ];
  return output(lines.join('\n'), {
    presentation: {
      title: status === 'Saved' ? 'Change saved' : 'Change undone',
      kpis,
      note:
        status === 'Saved'
          ? 'Planner-only change; Jira and Workday are unchanged.'
          : 'The previous planner values apply again.'
    },
    edit
  });
}

/** Target dates always travel with their work item; the planned epic is the default. */
function withTargetPair(operation: ManagerEditOperation, epicId: string): ManagerEditOperation {
  if (operation.kind !== 'SAVE_PLANNING') return operation;
  if (operation.targetDate && !operation.targetWorkItemId) return { ...operation, targetWorkItemId: epicId };
  if (!operation.targetDate && operation.targetWorkItemId) return { ...operation, targetWorkItemId: undefined };
  return operation;
}

const failure = (error: unknown): SpecialistOutput | undefined => {
  if (error instanceof ManagerEditError) return output(`I couldn't make that change: ${error.message}`);
  if (error instanceof ZodError) return output(`I couldn't make that change: ${error.issues[0]?.message ?? 'the values are invalid'}.`);
  return undefined;
};

/** Applies a manager edit typed in chat or submitted from an answer's form or button. */
export async function runManagerEdit(
  ctx: ManagerEditContext,
  request: ManagerEditRequest,
  requested?: ManagerAction | null
): Promise<ManagerEditOutcome> {
  const edits = ctx.edits;
  if (!edits)
    return {
      output: output(
        'Editing from chat is not enabled in this environment. Use Team setup in the Planner to change team members, leave or planning inputs.'
      )
    };
  if (!canUse(ctx.principal, 'team:write'))
    return {
      output: output(
        'Your role can view the plan but cannot change it. Ask a manager to make this change, or use Team setup if you have manager access.'
      )
    };
  const dataset = await ctx.datasets.getDataset();
  if (!ctx.principal.teamIds.includes('*') && !ctx.principal.teamIds.includes(dataset.teamId))
    return { output: output(`You do not have access to team ${dataset.teamName}.`) };

  let action = requested ?? undefined;
  if (!action) {
    const resolution = await resolve({ ...ctx, edits }, dataset, request);
    if ('reply' in resolution) return { output: resolution.reply };
    action = resolution.action;
  }
  const before = snapshot(dataset, ctx.epicId);
  try {
    if (action.kind === 'UNDO') {
      const result = await edits.undo(ctx.principal.userId, action.token, 'chat');
      const after = snapshot(await ctx.datasets.getDataset(), ctx.epicId);
      return {
        output: changeOutput('Undone', result.summary, before, after, { summary: result.summary, undone: true }),
        lastEdit: null
      };
    }
    const result = await edits.apply(ctx.principal.userId, withTargetPair(action, ctx.epicId), 'chat');
    const after = snapshot(await ctx.datasets.getDataset(), ctx.epicId);
    return {
      output: changeOutput('Saved', result.summary, before, after, { summary: result.summary, undoToken: result.undoToken }),
      lastEdit: { undoToken: result.undoToken, summary: result.summary }
    };
  } catch (error) {
    const reply = failure(error);
    if (reply) return { output: reply };
    throw error;
  }
}
