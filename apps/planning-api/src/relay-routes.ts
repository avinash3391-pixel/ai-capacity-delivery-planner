import { z } from 'zod';
import { STORY_STATUSES } from '@planner/domain/relay';
import type { RelayActor, RelayCommand, RelayService, ExchangeCommand } from '@planner/data';
import { RelayAssistant, type Principal, type RelayConversationTurn } from '@planner/intelligence';
import type { RouteSpec } from './server.js';

const isoDate = z.iso.date();
const sprintId = z.number().int().min(1).max(10_000);
const id = z.string().trim().min(1).max(120);
const skill = z.string().trim().min(1).max(40);
const halfHours = z
  .number()
  .min(1)
  .max(12)
  .refine((value) => Number.isInteger(value * 2), 'Use whole or half hours.');
const weekdays = z
  .array(z.number().int().min(1).max(7))
  .min(1)
  .max(7)
  .transform((days) => days as (1 | 2 | 3 | 4 | 5 | 6 | 7)[]);

const relayCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('generate-breakdown'), requirementId: id }),
  z.object({
    kind: z.literal('save-story'),
    story: z.object({
      id: id.optional(),
      requirementId: id,
      title: z.string().trim().min(1).max(200),
      estimate: z.number().positive().max(400),
      skill,
      dependsOn: z.array(id).max(20).optional(),
      acceptance: z.string().max(2000).optional(),
      description: z.string().max(4000).optional(),
      remaining: z.number().min(0).max(400).optional()
    })
  }),
  z.object({ kind: z.literal('delete-story'), storyId: id }),
  z.object({
    kind: z.literal('apply-allocation'),
    assignments: z
      .array(z.object({ storyId: id, assigneeId: id.nullable(), sprintId: sprintId.nullable(), manual: z.boolean() }))
      .min(1)
      .max(200)
  }),
  z.object({
    kind: z.literal('assign-story'),
    storyId: id,
    assigneeId: id.nullable().optional(),
    sprintId: sprintId.nullable().optional()
  }),
  z.object({
    kind: z.literal('plan-requirement'),
    requirementId: id,
    startSprint: sprintId.nullable().optional(),
    targetSprint: sprintId.nullable().optional()
  }),
  z.object({
    kind: z.literal('apply-scenario'),
    memberId: id,
    start: isoDate,
    end: isoDate,
    mode: z.enum(['leave', 'recovery']),
    includeManual: z.boolean().optional()
  }),
  z.object({ kind: z.literal('approve') }),
  z.object({ kind: z.literal('publish') }),
  z.object({
    kind: z.literal('sync-jira'),
    storyId: id,
    status: z.enum(STORY_STATUSES),
    logged: z.number().min(0).max(2000),
    remaining: z.number().min(0).max(2000),
    readyOn: isoDate.nullable().optional(),
    blocker: z.string().max(500).optional()
  }),
  z.object({
    kind: z.literal('save-member'),
    member: z.object({
      id: id.optional(),
      name: z.string().trim().min(1).max(120),
      role: z.string().trim().min(1).max(120),
      work: halfHours,
      skills: z.array(skill).min(1).max(12),
      weekdays: weekdays.nullable().optional(),
      location: z.string().trim().min(1).max(20).nullable().optional()
    })
  }),
  z.object({ kind: z.literal('remove-member'), memberId: id }),
  z.object({
    kind: z.literal('add-leave'),
    memberId: id,
    start: isoDate,
    end: isoDate,
    reason: z.string().max(200).optional()
  }),
  z.object({ kind: z.literal('remove-leave'), memberId: id, index: z.number().int().min(0).max(100) }),
  z.object({ kind: z.literal('set-reserve'), reserve: z.number().int().min(0).max(75) }),
  z.object({
    kind: z.literal('set-team-calendar'),
    location: z.string().trim().min(1).max(20),
    hoursPerDay: halfHours,
    workingWeekdays: weekdays
  }),
  z.object({ kind: z.literal('set-goal'), goal: z.string().trim().min(1).max(500) })
]);

const exchangeCommand = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create-request'),
    teamId: id,
    skill,
    count: z.number().int().min(1).max(5),
    pct: z.union([z.literal(50), z.literal(100)]),
    from: sprintId,
    to: sprintId,
    priority: z.enum(['P1', 'P2', 'P3']),
    reason: z.string().trim().min(1).max(500)
  }),
  z.object({ kind: z.literal('withdraw-request'), requestId: id }),
  z.object({ kind: z.literal('propose'), requestId: id, donorTeamId: id, personId: id, consolidate: z.boolean() }),
  z.object({ kind: z.literal('approve-donor'), proposalId: id }),
  z.object({ kind: z.literal('decline'), proposalId: id }),
  z.object({ kind: z.literal('activate'), proposalId: id }),
  z.object({ kind: z.literal('cancel'), proposalId: id }),
  z.object({ kind: z.literal('return-loan'), loanId: id, effectiveDate: isoDate.optional() }),
  z.object({ kind: z.literal('extend-loan'), loanId: id, toSprint: sprintId })
]);

export const toActor = (principal: Principal & { name?: string }): RelayActor => ({
  userId: principal.userId,
  name: principal.name,
  roles: principal.roles,
  teamIds: principal.teamIds
});

const teamParam = (params: unknown) => (params as { teamId: string }).teamId;
const assistantInput = z.object({
  question: z.string().trim().min(2).max(500),
  sprint: sprintId.optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().trim().min(1).max(4000)
      })
    )
    .max(12)
    .default([])
});

export function relayRoutes(relay: RelayService, assistant = new RelayAssistant(relay, { models: null })): RouteSpec[] {
  return [
    {
      method: 'GET',
      path: '/v1/relay/teams',
      operationId: 'relayTeams',
      summary: 'Teams in the engineering network and what the caller may do in each',
      tag: 'relay',
      handler: async ({ principal }) => relay.teams(toActor(principal))
    },
    {
      method: 'GET',
      path: '/v1/relay/program/portfolio',
      operationId: 'relayProgramPortfolio',
      summary: 'Program manager portfolio across all accessible teams for one sprint',
      tag: 'relay',
      query: z.object({ sprint: z.coerce.number().int().min(1).optional() }),
      handler: async ({ principal, input }) =>
        relay.programPortfolio(toActor(principal), input.sprint as number | undefined)
    },
    {
      method: 'POST',
      path: '/v1/relay/program/assistant',
      operationId: 'relayProgramAssistant',
      summary: 'Ask for read-only planning intelligence across all accessible teams',
      tag: 'relay',
      body: assistantInput,
      handler: async ({ principal, input }) =>
        assistant.answerProgram(
          toActor(principal),
          input.question as string,
          input.sprint as number | undefined,
          input.history as RelayConversationTurn[]
        )
    },
    {
      method: 'GET',
      path: '/v1/relay/teams/:teamId/workspace',
      operationId: 'relayWorkspace',
      summary: 'Team planning workspace with schedule, sprint scope, Jira progress, roadmap and review',
      tag: 'relay',
      handler: async ({ principal, request }) => relay.workspaceView(toActor(principal), teamParam(request.params))
    },
    {
      method: 'POST',
      path: '/v1/relay/teams/:teamId/allocation/preview',
      operationId: 'relayPreviewAllocation',
      summary: 'Preview the AI sprint allocation with optional manager overrides (nothing is saved)',
      tag: 'relay',
      body: z.object({
        overrides: z
          .array(
            z.object({ storyId: id, assigneeId: id.nullable().optional(), sprintId: sprintId.nullable().optional() })
          )
          .max(200)
          .default([])
      }),
      handler: async ({ principal, request, input }) =>
        relay.previewAllocation(
          toActor(principal),
          teamParam(request.params),
          input.overrides as { storyId: string; assigneeId?: string | null; sprintId?: number | null }[]
        )
    },
    {
      method: 'POST',
      path: '/v1/relay/teams/:teamId/scenario/preview',
      operationId: 'relayPreviewScenario',
      summary: 'What-if: impact of leave on every requirement and a recovery proposal (nothing is saved)',
      tag: 'relay',
      body: z.object({ memberId: id, start: isoDate, end: isoDate, includeManual: z.boolean().default(false) }),
      handler: async ({ principal, request, input }) =>
        relay.previewScenario(
          toActor(principal),
          teamParam(request.params),
          { memberId: input.memberId as string, start: input.start as string, end: input.end as string },
          input.includeManual as boolean
        )
    },
    {
      method: 'POST',
      path: '/v1/relay/teams/:teamId/commands',
      operationId: 'relayCommand',
      summary: 'Change the team plan (manager only; optimistic concurrency with expectedVersion)',
      tag: 'relay',
      idempotent: true,
      consequential: true,
      body: z.object({ command: relayCommand, expectedVersion: z.number().int().min(0).optional() }),
      handler: async ({ principal, request, input }) =>
        relay.execute(
          toActor(principal),
          teamParam(request.params),
          input.command as RelayCommand,
          input.expectedVersion as number | undefined
        )
    },
    {
      method: 'POST',
      path: '/v1/relay/teams/:teamId/assistant',
      operationId: 'relayAssistant',
      summary: 'Ask the planning assistant; answers come from the same deterministic engine views',
      tag: 'relay',
      body: assistantInput,
      handler: async ({ principal, request, input }) =>
        assistant.answer(
          toActor(principal),
          teamParam(request.params),
          input.question as string,
          input.sprint as number | undefined,
          input.history as RelayConversationTurn[]
        )
    },
    {
      method: 'GET',
      path: '/v1/relay/exchange',
      operationId: 'relayExchange',
      summary: 'Capacity exchange: team capacity, requests, proposals, loans and skill balance for a sprint',
      tag: 'relay',
      query: z.object({ sprint: z.coerce.number().int().min(1).default(45) }),
      handler: async ({ principal, input }) => relay.exchangeView(toActor(principal), input.sprint as number)
    },
    {
      method: 'GET',
      path: '/v1/relay/exchange/requests/:requestId/matches',
      operationId: 'relayMatches',
      summary: 'Feasible engineers for a resource request, with the effect on both teams',
      tag: 'relay',
      handler: async ({ principal, request }) =>
        relay.exchangeMatches(toActor(principal), (request.params as { requestId: string }).requestId)
    },
    {
      method: 'POST',
      path: '/v1/relay/exchange/commands',
      operationId: 'relayExchangeCommand',
      summary: 'Post requests and run the loan lifecycle (lending manager approves, then borrowing manager confirms)',
      tag: 'relay',
      idempotent: true,
      consequential: true,
      body: z.object({ command: exchangeCommand, expectedVersion: z.number().int().min(0).optional() }),
      handler: async ({ principal, input }) =>
        relay.executeExchange(
          toActor(principal),
          input.command as ExchangeCommand,
          input.expectedVersion as number | undefined
        )
    },
    {
      method: 'POST',
      path: '/v1/relay/demo/reset',
      operationId: 'relayDemoReset',
      summary: 'Reset all Relay demo workspaces and exchange state to the clean seed (local mock sandbox only)',
      tag: 'relay',
      consequential: true,
      handler: async ({ principal }) => relay.resetDemo(toActor(principal))
    }
  ];
}
