import { randomUUID } from 'node:crypto';
import { DefaultAzureCredential } from '@azure/identity';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import {
  createPlanningDatasetProvider,
  defaultEpicId,
  JiraCommentWriter,
  type PlanningDatasetProvider
} from '@planner/connectors';
import type { AuditLog, ManagerEditService, RateLimiter } from '@planner/data';
import type { ManagerAction, RequiredPlanningInput, ValidatedAssessment } from '@planner/domain';
import type { SprintEstimate } from '@planner/planning';
import { knowledgeCorpus } from '@planner/fixtures';
import { createKnowledgeRuntime } from '@planner/knowledge';
import { countEvent, loadConfig, traced, type AppConfig } from '@planner/platform';
import {
  Command,
  createPlannerGraph,
  type ApprovalDecision,
  type ApprovalRequest,
  type PlannerGraph,
  type PlannerGraphDependencies
} from './graph.js';
import { AzurePromptShield, HeuristicPromptShield, type PromptShield } from './guardrails.js';
import { createModelSet, type ModelSet } from './llm.js';
import type { ReplyEdit, ReplyPresentation } from './specialists.js';
import {
  createPlanningTools,
  type KnowledgeSearch,
  type Principal,
  type ToolRegistry,
  type WriteBack
} from './tools.js';

export interface AgentOptions {
  /** null forces deterministic mode even when a model is configured. */
  models?: ModelSet | null;
  shield?: PromptShield;
  checkpointer?: BaseCheckpointSaver;
  registry?: ToolRegistry;
  audit?: AuditLog;
  rateLimiter?: RateLimiter;
  knowledge?: KnowledgeSearch;
  writeBack?: WriteBack;
  writeBackEnabled?: boolean;
  /** Enables planner-only manager edits (roster, leave, planning inputs) from chat. */
  managerEdits?: ManagerEditService;
}

export interface RespondOptions {
  /** Conversation id; reuse it for follow-up questions and approvals. */
  threadId?: string;
  principal?: Principal;
}

export interface AgentReply {
  text: string;
  threadId: string;
  intent?: string;
  routedBy?: string;
  usedModel: boolean;
  issues: string[];
  verdict?: string;
  missingInputs?: RequiredPlanningInput[];
  sprintEstimate?: SprintEstimate;
  presentation?: ReplyPresentation;
  edit?: ReplyEdit;
  pendingApproval?: ApprovalRequest;
}

/** Local CLI and demo identity; hosted channels must pass the signed-in user's principal. */
export const LOCAL_PRINCIPAL: Principal = { userId: 'local-user', roles: ['MANAGER'], teamIds: ['*'] };

function defaultShield(config: AppConfig): PromptShield {
  if (!config.contentSafety) return new HeuristicPromptShield();
  const { endpoint, key } = config.contentSafety;
  return new AzurePromptShield(endpoint, key ? { key } : { credential: new DefaultAzureCredential() });
}

/** Durable conversation state in PostgreSQL when the data store is configured; otherwise in memory. */
export async function createCheckpointer(config: AppConfig = loadConfig()): Promise<BaseCheckpointSaver | undefined> {
  if (config.store.kind !== 'postgres') return undefined;
  const saver = PostgresSaver.fromConnString(config.store.databaseUrl);
  await saver.setup();
  return saver;
}

export class CapacityPlannerAgent {
  private readonly graph: PlannerGraph;
  private readonly deps: PlannerGraphDependencies;

  constructor(
    datasets: PlanningDatasetProvider = createPlanningDatasetProvider(),
    epicId?: string,
    options: AgentOptions = {}
  ) {
    const config = loadConfig();
    const shield = options.shield ?? defaultShield(config);
    const teamId = config.planning.teamId ?? 'phoenix';
    const runtime = config.flags.knowledge
      ? createKnowledgeRuntime(config, {
          datasets,
          teamId,
          screen: async (documents) => (await shield.analyze('', documents)).documentAttacks,
          seedDocuments:
            config.data.source === 'mock'
              ? knowledgeCorpus.map((document) => ({ ...document, teamId, source: 'REPOSITORY' as const }))
              : undefined
        })
      : undefined;
    const knowledge = options.knowledge ?? runtime;
    this.deps = {
      datasets,
      epicId: epicId ?? defaultEpicId(config),
      registry: options.registry ?? createPlanningTools(),
      models: options.models === null ? undefined : (options.models ?? createModelSet(config.llm)),
      shield,
      checkpointer: options.checkpointer,
      writeBackEnabled: options.writeBackEnabled ?? config.flags.writeBack,
      audit: options.audit,
      rateLimiter: options.rateLimiter,
      knowledge,
      similarWork: runtime ? (query, records) => runtime.similarity(query, records) : undefined,
      managerEdits: options.managerEdits,
      writeBack:
        options.writeBack ??
        (config.flags.writeBack && config.jira
          ? new JiraCommentWriter({
              ...config.jira,
              userAgent: config.http.userAgent,
              timeoutMs: config.http.timeoutMs
            })
          : undefined)
    };
    this.graph = createPlannerGraph(this.deps);
  }

  /** Tools the principal may call, with JSON schemas. */
  listTools(principal: Principal = LOCAL_PRINCIPAL) {
    return this.deps.registry.describe(principal);
  }

  /**
   * Direct tool call (CLI, automation) with the assistant's registry, knowledge, RBAC and rate limits.
   * Write tools stay disabled here: they need the assistant's human-approval step.
   */
  async invokeTool(name: string, input: unknown, principal: Principal = LOCAL_PRINCIPAL): Promise<unknown> {
    const { datasets, registry, epicId, audit, rateLimiter, knowledge, similarWork } = this.deps;
    return registry.invoke(name, input, {
      dataset: await datasets.getDataset(),
      epicId,
      principal,
      flags: { writeBack: false },
      audit,
      rateLimiter,
      knowledge,
      similarWork
    });
  }

  async respond(message: string, options: RespondOptions = {}): Promise<string> {
    return (await this.respondDetailed(message, options)).text;
  }

  async respondDetailed(message: string, options: RespondOptions = {}): Promise<AgentReply> {
    const threadId = options.threadId ?? randomUUID();
    const config = { configurable: { thread_id: threadId, principal: options.principal ?? LOCAL_PRINCIPAL } };
    return traced('assistant.turn', {}, async (span) => {
      await this.graph.invoke({ question: message.trim(), requestedAction: null }, config);
      const reply = await this.reply(config);
      const outcome = {
        intent: reply.intent ?? 'unknown',
        routed_by: reply.routedBy ?? 'unknown',
        used_model: reply.usedModel,
        verdict: reply.verdict ?? 'none',
        validation: reply.issues.length ? 'issues' : 'clean',
        approval: reply.pendingApproval ? 'pending' : 'none'
      };
      span.setAttributes(Object.fromEntries(Object.entries(outcome).map(([key, value]) => [`planner.${key}`, value])));
      countEvent('assistant.turn', outcome);
      return reply;
    });
  }

  /** Applies a manager edit or undo submitted from a form or button in an earlier answer. */
  async applyAction(action: ManagerAction, options: RespondOptions = {}): Promise<AgentReply> {
    const threadId = options.threadId ?? randomUUID();
    const config = { configurable: { thread_id: threadId, principal: options.principal ?? LOCAL_PRINCIPAL } };
    await this.graph.invoke({ question: 'Apply a manager edit from the planner answer', requestedAction: action }, config);
    return this.reply(config);
  }

  async resolveApproval(
    threadId: string,
    decision: ApprovalDecision,
    principal: Principal = LOCAL_PRINCIPAL
  ): Promise<AgentReply> {
    const config = { configurable: { thread_id: threadId, principal } };
    await this.graph.invoke(new Command({ resume: decision }), config);
    return this.reply(config);
  }

  private async reply(config: { configurable: { thread_id: string } }): Promise<AgentReply> {
    const snapshot = await this.graph.getState(config);
    const state = snapshot.values as Partial<{
      response: string | null;
      intent: { type: string };
      routedBy: string;
      usedModel: boolean;
      issues: string[];
      output: {
        assessment?: ValidatedAssessment;
        sprintEstimate?: SprintEstimate;
        presentation?: ReplyPresentation;
        edit?: ReplyEdit;
      } | null;
    }>;
    const pendingApproval = snapshot.tasks
      .flatMap((task) => task.interrupts)
      .map((entry) => entry.value as ApprovalRequest)[0];
    const missingInputs = Array.from(
      new Map(
        (state.output?.assessment?.evidence.issues ?? [])
          .flatMap((issue) => issue.requiredInputs ?? [])
          .map((input) => [`${input.subjectId ?? ''}:${input.name}`, input])
      ).values()
    );
    return {
      text: pendingApproval
        ? `**Approval needed**\n${pendingApproval.summary}\n\nNothing has been changed yet. Approve or reject this request to continue.`
        : (state.response ?? ''),
      threadId: config.configurable.thread_id,
      intent: state.intent?.type,
      routedBy: state.routedBy,
      usedModel: state.usedModel ?? false,
      issues: state.issues ?? [],
      verdict: state.output?.assessment?.verdict,
      missingInputs: missingInputs.length ? missingInputs : undefined,
      sprintEstimate: state.output?.sprintEstimate,
      presentation: state.output?.presentation,
      edit: state.output?.edit,
      pendingApproval
    };
  }
}
