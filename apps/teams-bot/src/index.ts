import '@planner/platform/load-env';
import { App, HttpPlugin } from '@microsoft/teams.apps';
import { createPlanningDatasetProvider } from '@planner/connectors';
import { createDataPlatform, type AlertDelivery, type WeeklyDigest } from '@planner/data';
import { CapacityPlannerAgent, createCheckpointer, type Role } from '@planner/intelligence';
import { DEFAULT_EPIC_ID } from '@planner/planning';
import { loadConfig, log } from '@planner/platform';
import { alertCard, answerCard, approvalCard, asAttachment, digestCard } from './cards.js';
import { principalForTeamsUser } from './identity.js';

const config = loadConfig();
const skipAuth = config.teamsSkipAuth;
const platform = await createDataPlatform(config);
const teamId = config.planning.teamId ?? 'phoenix';
const identity = {
  teamId,
  defaultRole: config.teams.defaultRole as Role,
  assignments: config.teams.roleAssignments as Record<string, Role[]>
};

const http = new HttpPlugin(undefined, { dangerouslyAllowUnauthenticatedRequests: skipAuth });
const app = new App({ dangerouslyAllowUnauthenticatedRequests: skipAuth, plugins: [http] });
const planner = new CapacityPlannerAgent(createPlanningDatasetProvider(), config.planning.epicId ?? DEFAULT_EPIC_ID, {
  checkpointer: await createCheckpointer(config),
  audit: platform.audit,
  rateLimiter: platform.rateLimiter
});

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

async function answer(message: string, conversationId: string, aadObjectId: string | undefined) {
  const principal = principalForTeamsUser(aadObjectId, identity);
  const reply = await planner.respondDetailed(message, { threadId: conversationId, principal });
  return reply.pendingApproval ? approvalCard(reply.pendingApproval, reply.threadId) : answerCard(reply);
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
