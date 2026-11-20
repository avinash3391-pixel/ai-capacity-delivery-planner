import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { createMemoryDataPlatform, workerSubscriptions, type MemoryAuditLog } from '@planner/data';
import { createWebhookServer, verifyJiraSignature } from '../src/webhooks.js';
import { createSyncWorker, type PlanAlert } from '../src/worker.js';

const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

describe('Jira webhook signatures', () => {
  it('accepts only a matching HMAC-SHA256 signature', () => {
    const body = '{"webhookEvent":"jira:issue_updated"}';
    expect(verifyJiraSignature('s3cret', body, sign('s3cret', body))).toBe(true);
    expect(verifyJiraSignature('s3cret', body, sign('other', body))).toBe(false);
    expect(verifyJiraSignature('s3cret', body, undefined)).toBe(false);
  });
});

describe('webhook server', () => {
  const servers: ReturnType<typeof createWebhookServer>[] = [];
  afterEach(() => servers.forEach((server) => server.close()));

  it('rejects unsigned calls and queues signed changes through the outbox', async () => {
    const platform = createMemoryDataPlatform();
    const server = createWebhookServer({ outbox: platform.outbox, teamId: 'phoenix', jiraSecret: 's3cret' });
    servers.push(server);
    server.listen(0);
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/jira`;
    const body = JSON.stringify({ webhookEvent: 'jira:issue_updated', issue: { key: 'TASK-4' } });

    expect((await fetch(url, { method: 'POST', body })).status).toBe(401);
    const accepted = await fetch(url, { method: 'POST', body, headers: { 'X-Hub-Signature': sign('s3cret', body) } });
    expect(accepted.status).toBe(202);
    await expect(platform.outbox.claimPending(5)).resolves.toEqual([
      expect.objectContaining({
        topic: 'source.changed',
        payload: { source: 'JIRA', event: 'jira:issue_updated', issueKey: 'TASK-4' }
      })
    ]);
  });
});

describe('sync worker', () => {
  it('stores a snapshot, recomputes the plan once and raises high-severity alerts', async () => {
    const platform = createMemoryDataPlatform();
    const sent: PlanAlert[] = [];
    const worker = createSyncWorker({
      platform,
      live: new MockPlanningDatasetProvider(),
      teamId: 'phoenix',
      epicId: 'PDS-117632',
      source: 'MOCK',
      alerts: { send: async (alerts) => void sent.push(...alerts) }
    });
    for (const subscription of workerSubscriptions) await platform.bus.subscribe(subscription, worker.handle);

    await worker.reconcile();
    await worker.reconcile();

    const actions = (platform.audit as MemoryAuditLog).events.map((event) => event.action);
    expect(actions.filter((action) => action === 'plan.recomputed')).toHaveLength(1);
    expect(actions).toContain('alerts.evaluated');
    expect(sent.some((alert) => alert.message.includes('React Native'))).toBe(true);
    expect(
      await platform.blobs.get(
        'plan-snapshots',
        `phoenix/${(await platform.datasets.latestDataset('phoenix'))?.inputHash}.json`
      )
    ).toBeDefined();
    const predictions = await platform.learning.predictions('phoenix', 'PDS-117632');
    expect(predictions).toEqual([
      expect.objectContaining({ asOfDate: '2026-11-20', predictedCompletion: '2026-12-21', p85: '2026-12-25' })
    ]);

    const resent = await worker.evaluateAlerts((await platform.datasets.latestDataset('phoenix'))?.inputHash ?? '');
    expect(resent).toEqual([]);
  });

  it('queues alerts and one weekly digest for the Teams bot', async () => {
    const platform = createMemoryDataPlatform();
    const worker = createSyncWorker({
      platform,
      live: new MockPlanningDatasetProvider(),
      teamId: 'phoenix',
      epicId: 'PDS-117632',
      source: 'MOCK'
    });
    const delivered: string[] = [];
    for (const subscription of workerSubscriptions) await platform.bus.subscribe(subscription, worker.handle);
    await platform.bus.subscribe('teams-delivery', async (message) => void delivered.push(message.topic));

    await worker.reconcile();
    expect(delivered).toContain('alerts.deliver');

    expect(await worker.weeklyDigest(new Date('2026-11-22T09:00:00Z'))).toBeUndefined();
    const digest = await worker.weeklyDigest(new Date('2026-11-23T09:00:00Z'));
    expect(digest).toMatchObject({
      week: '2026-W48',
      completionDate: '2026-12-21',
      calibration: { status: 'NO_OUTCOMES', predictions: 0 }
    });
    expect(digest?.risks[0]?.severity).toBe('HIGH');
    expect(await worker.weeklyDigest(new Date('2026-11-23T15:00:00Z'))).toBeUndefined();
  });

  it('routes each topic to one subscription and reprocesses a message after a failed attempt', async () => {
    const platform = createMemoryDataPlatform();
    let attempts = 0;
    const worker = createSyncWorker({
      platform,
      live: new MockPlanningDatasetProvider(),
      teamId: 'phoenix',
      epicId: 'PDS-117632',
      source: 'MOCK',
      ingestKnowledge: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('index unavailable');
      }
    });
    const received: string[] = [];
    for (const subscription of workerSubscriptions) {
      await platform.bus.subscribe(subscription, async (message) => {
        received.push(subscription);
        await worker.handle(message);
      });
    }
    const message = { id: 'm-1', topic: 'knowledge.ingest' as const, teamId: 'phoenix', payload: {} };

    await expect(worker.handle(message)).rejects.toThrow('index unavailable');
    await worker.handle(message);
    await worker.handle(message);
    expect(attempts).toBe(2);

    await platform.bus.publish({ ...message, id: 'm-2' });
    expect(received).toEqual(['knowledge-ingest']);
  });
});
