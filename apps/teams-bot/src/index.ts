import '@planner/platform/load-env';
import { App, ExpressAdapter } from '@microsoft/teams.apps';
import { createPlanningDatasetProvider, defaultEpicId } from '@planner/connectors';
import {
  createDataPlatform,
  ManagerEditService,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider,
  RelayService,
  type AlertDelivery,
  type WeeklyDigest
} from '@planner/data';
import { parseManagerAction } from '@planner/domain';
import { createRelayCalendar, createRelayNetwork } from '@planner/fixtures';
import {
  CapacityPlannerAgent,
  createCheckpointer,
  createRelayAssistant,
  withIssueLinks,
  type AgentReply,
  type RelayConversationTurn,
  type Role
} from '@planner/intelligence';
import { loadConfig, log } from '@planner/platform';
import { alertCard, answerCard, approvalCard, asAttachment, digestCard } from './cards.js';
import { principalForTeamsUser, relayAssistantScope } from './identity.js';

const config = loadConfig();
const skipAuth = config.teamsSkipAuth;
const platform = await createDataPlatform(config);
const teamId = config.planning.teamId ?? 'phoenix';
const identity = {
  teamId,
  defaultRole: config.teams.defaultRole as Role,
  assignments: config.teams.roleAssignments as Record<string, Role[]>
};

const http = new ExpressAdapter();
const app = new App({ dangerouslyAllowUnauthenticatedRequests: skipAuth, httpServerAdapter: http });
const datasets = new ManagerPlanningDatasetProvider(
  new ManagerLeaveDatasetProvider(
    new ManagerRosterDatasetProvider(createPlanningDatasetProvider(), platform.managerMembership),
    platform.managerLeaves
  ),
  platform.managerPlanning
);
const planner = new CapacityPlannerAgent(datasets, defaultEpicId(config), {
  checkpointer: await createCheckpointer(config),
  audit: platform.audit,
  rateLimiter: platform.rateLimiter,
  managerEdits: new ManagerEditService(datasets, platform)
});
const relayClock = config.demoAsOfDate ? () => new Date(`${config.demoAsOfDate}T12:00:00Z`) : () => new Date();
const relayAsOf = relayClock().toISOString().slice(0, 10);
const relay = new RelayService({
  store: platform.relay,
  calendar: createRelayCalendar(relayAsOf),
  seed: () => createRelayNetwork(relayAsOf),
  audit: platform.audit,
  clock: relayClock
});
const relayAssistant = createRelayAssistant(relay, config);
const relayThreads = new Map<string, RelayConversationTurn[]>();

http.get('/', (_request: unknown, response: { status(code: number): { json(body: object): void } }) => {
  response
    .status(200)
    .json({ service: 'AI Capacity & Delivery Planner', status: 'running', messagingEndpoint: '/api/messages' });
});

async function rememberConversation(conversationId: string) {
  const key = `teams:conversations:${teamId}`;
  const known = (await platform.cache.get<string[]>(key)) ?? [];
  if (!known.includes(conversationId))
    await platform.cache.set(key, [...known, conversationId].slice(-200), 365 * 86_400);
}

const render = (reply: AgentReply) =>
  reply.pendingApproval
    ? approvalCard(reply.pendingApproval, reply.threadId)
    : answerCard(
        { ...reply, presentation: withIssueLinks(reply.presentation, config.jira?.baseUrl) },
        config.api.dashboardUrl,
        config.jira?.baseUrl
      );

async function answer(message: string, conversationId: string, aadObjectId: string | undefined) {
  const principal = principalForTeamsUser(aadObjectId, identity);
  const history = relayThreads.get(conversationId) ?? [];
  const actor = { userId: principal.userId, roles: principal.roles, teamIds: principal.teamIds };
  const response =
    relayAssistantScope(principal) === 'program'
      ? await relayAssistant.answerProgram(actor, message, undefined, history)
      : await relayAssistant.answer(actor, teamId, message, undefined, history);
  relayThreads.set(
    conversationId,
    [
      ...history,
      { role: 'user', content: message } as const,
      { role: 'assistant', content: response.text } as const
    ].slice(-10)
  );
  const reply: AgentReply = {
    text: response.text,
    threadId: conversationId,
    intent: response.orchestration?.intent,
    routedBy: response.orchestration?.routedBy,
    usedModel: response.orchestration?.usedModel ?? false,
    issues: response.orchestration?.fallbackReason ? [response.orchestration.fallbackReason] : [],
    presentation: {
      ...(response.priorities?.length
        ? {
            status: {
              label: response.priorities[0].title,
              detail: response.priorities[0].detail,
              tone: 'danger'
            }
          }
        : {}),
      ...(response.table
        ? {
            tables: [relayPresentationTable(response.table.columns, response.table.rows)]
          }
        : {}),
      note: response.followUps?.join(' · ')
    }
  };
  return render(reply);
}

function relayPresentationTable(columns: string[], rows: string[][]) {
  if (!(columns[0] === 'Owner' && columns.includes('Jira'))) {
    return {
      title: 'Planning evidence',
      columns,
      rows: rows.map((row) => row.map((value) => issueCell(value)))
    };
  }
  const owner = columns.indexOf('Owner');
  const jira = columns.indexOf('Jira');
  const title = columns.indexOf('Title');
  const status = columns.indexOf('Status');
  const remaining = columns.indexOf('Remaining');
  return {
    title: 'Relay Jira assignments',
    columns: ['Work item', 'Owner', 'Status', 'Left'],
    rows: rows.map((row) => [
      issueCell(row[jira] ?? '—', row[title]),
      { text: row[owner] ?? 'Unassigned' },
      { text: row[status] ?? '—' },
      { text: row[remaining] ?? '—' }
    ])
  };
}

function issueCell(key: string, title?: string) {
  const jiraKey = /^[A-Z][A-Z0-9]+-\d+$/.test(key) ? key : undefined;
  const url = jiraKey ? issueUrl(jiraKey) : undefined;
  return { text: title ? `${key}\n${title}` : key, ...(jiraKey ? { jiraKey } : {}), ...(url ? { url } : {}) };
}

function issueUrl(key: string) {
  // Relay mock issues are not PDS issues in the old classic dataset and must stay local.
  // A real Jira base URL is used only for live-data mode.
  if (config.data.source !== 'mock' && config.jira?.baseUrl) {
    return `${config.jira.baseUrl.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`;
  }
  const dashboard = config.api.dashboardUrl ?? (skipAuth ? 'http://localhost:5173' : undefined);
  return dashboard ? `${dashboard.replace(/\/+$/, '')}/planning/progress?jira=${encodeURIComponent(key)}` : undefined;
}

const notice = (value: string) => ({
  statusCode: 200 as const,
  type: 'application/vnd.microsoft.activity.message' as const,
  value
});

/** Show-card form inputs are namespaced by form id so several forms can share one card. */
function submittedValues(data: Record<string, unknown>): Record<string, unknown> {
  const formId = typeof data.formId === 'string' ? data.formId : undefined;
  return Object.fromEntries(
    Object.entries(data).flatMap(([key, value]) => {
      if (formId && key.startsWith(`${formId}.`)) return [[key.slice(formId.length + 1), value]];
      return key.includes('.') ? [] : [[key, value]];
    })
  );
}

app.on('message', async ({ send, activity }) => {
  await send({ type: 'typing' });
  await rememberConversation(activity.conversation.id);
  const card = await answer(activity.text?.trim() ?? '', activity.conversation.id, activity.from.aadObjectId);
  await send({ type: 'message', attachments: [asAttachment(card)] });
});

app.on('card.action', async ({ activity, send }) => {
  const action = activity.value.action as { verb?: string; data?: Record<string, unknown> };
  const data = action.data ?? {};
  const principal = principalForTeamsUser(activity.from.aadObjectId, identity);
  if (action.verb === 'approval' && typeof data.threadId === 'string') {
    const result = await planner.resolveApproval(
      data.threadId,
      { approved: data.approved === true, approverId: principal.userId },
      principal
    );
    return {
      statusCode: 200 as const,
      type: 'application/vnd.microsoft.activity.message' as const,
      value: result.text
    };
  }
  if (action.verb === 'manager_edit' || action.verb === 'save_planning_inputs') {
    let request;
    try {
      request = parseManagerAction(
        action.verb === 'save_planning_inputs'
          ? { ...submittedValues(data), kind: 'SAVE_PLANNING' }
          : submittedValues(data)
      );
    } catch {
      return notice('Some values are missing or invalid. Check the form and try again.');
    }
    const reply = await planner.applyAction(request, { threadId: activity.conversation.id, principal });
    const card = render(reply);
    // The SDK types refreshed cards with its card-builder model; ours is plain Adaptive Card JSON.
    if (request.kind === 'UNDO')
      return {
        statusCode: 200 as const,
        type: 'application/vnd.microsoft.card.adaptive' as const,
        value: card as never
      };
    await send({ type: 'message', attachments: [asAttachment(card)] });
    return notice(reply.edit ? 'Saved. Undo is available on the confirmation card.' : 'See the planner reply.');
  }
  if (action.verb === 'feedback') {
    await platform.audit.append({
      teamId,
      actor: principal.userId,
      action: 'assistant.feedback',
      subject: typeof data.intent === 'string' ? data.intent : undefined,
      details: {
        rating: data.rating === 1 ? 1 : -1,
        threadId: typeof data.threadId === 'string' ? data.threadId : null
      }
    });
    return {
      statusCode: 200,
      type: 'application/vnd.microsoft.activity.message',
      value: 'Thanks — your feedback helps tune the planner.'
    };
  }
  if (action.verb === 'ask' && typeof data.message === 'string') {
    const card = await answer(data.message, activity.conversation.id, activity.from.aadObjectId);
    await send({ type: 'message', attachments: [asAttachment(card)] });
    return { statusCode: 200 as const, type: 'application/vnd.microsoft.activity.message' as const, value: 'Done.' };
  }
  return {
    statusCode: 200 as const,
    type: 'application/vnd.microsoft.activity.message' as const,
    value: 'That action is not supported.'
  };
});

app.start(config.port).catch((error) => {
  console.error('Failed to start AI Capacity & Delivery Planner:', error);
  process.exitCode = 1;
});

// Proactive messages: alerts and the weekly digest from the sync worker go to every conversation that used the bot.
await platform.bus.subscribe('teams-delivery', async (message) => {
  if (message.teamId !== teamId) return;
  const card =
    message.topic === 'alerts.deliver'
      ? alertCard(
          config.planning.teamName ?? teamId,
          (message.payload as unknown as AlertDelivery).alerts,
          config.api.dashboardUrl
        )
      : digestCard(message.payload as unknown as WeeklyDigest, config.api.dashboardUrl);
  const conversations = (await platform.cache.get<string[]>(`teams:conversations:${teamId}`)) ?? [];
  for (const conversationId of conversations) {
    try {
      await app.send(conversationId, { type: 'message', attachments: [asAttachment(card)] });
    } catch (error) {
      // One removed or blocked conversation must not stop delivery to the others.
      log('warn', 'proactive delivery failed', { topic: message.topic, error });
    }
  }
});
