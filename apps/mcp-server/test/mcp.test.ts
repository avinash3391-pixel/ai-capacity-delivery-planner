import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { createPlanningTools, type Principal } from '@planner/intelligence';
import { createPlannerMcpServer } from '../src/server.js';

async function connect(principal: Principal) {
  const server = createPlannerMcpServer({
    registry: createPlanningTools(),
    datasets: new MockPlanningDatasetProvider(),
    epicId: 'PDS-117632',
    principal
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe('planner MCP server', () => {
  it('exposes read-only tools for the caller role and no write tools', async () => {
    const manager = await connect({ userId: 'm', roles: ['MANAGER'], teamIds: ['*'] });
    const names = (await manager.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['get_team_capacity', 'assess_delivery_date', 'simulate_scenario']));
    expect(names).not.toContain('add_jira_comment');

    const viewer = await connect({ userId: 'v', roles: ['VIEWER'], teamIds: ['phoenix'] });
    expect((await viewer.listTools()).tools.map((tool) => tool.name)).not.toContain('simulate_scenario');
  });

  it('answers tool calls from the deterministic engine and reports errors safely', async () => {
    const client = await connect({ userId: 'm', roles: ['MANAGER'], teamIds: ['*'] });
    const result = (await client.callTool({ name: 'get_team_capacity', arguments: {} })) as {
      content: { text: string }[];
    };
    expect(result.content[0]?.text).toContain('485 h available');

    const invalid = (await client.callTool({
      name: 'simulate_scenario',
      arguments: { operations: [{ kind: 'DEFER_WORK', workItemId: 'NOPE-1' }] }
    })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]?.text).toContain('NOPE-1');
  });

  it('serves plan and data-health resources and guarded prompts', async () => {
    const client = await connect({ userId: 'm', roles: ['MANAGER'], teamIds: ['*'] });
    const plan = await client.readResource({ uri: 'planner://teams/phoenix/plan' });
    const content = plan.contents[0];
    expect(content && 'text' in content ? (JSON.parse(content.text) as { verdict: string }).verdict : undefined).toBe(
      'AT_RISK'
    );
    const prompt = await client.getPrompt({ name: 'weekly-status', arguments: {} });
    expect(JSON.stringify(prompt.messages)).toContain('Do not state probabilities');
  });
});
