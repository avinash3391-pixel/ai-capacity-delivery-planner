import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PlanningDatasetProvider } from '@planner/connectors';
import { ToolError, type Principal, type ToolContext, type ToolRegistry } from '@planner/intelligence';

export interface PlannerMcpOptions {
  registry: ToolRegistry;
  datasets: PlanningDatasetProvider;
  epicId: string;
  principal: Principal;
}

const GUARDRAILS =
  'Use only numbers and dates returned by the planner tools. Do not state probabilities, guarantees or rankings of individual people. Say when data is missing or stale.';

/** Read-only planner exposure for MCP clients (Copilot Studio, IDE agents): tools, resources and prompts. */
export function createPlannerMcpServer(options: PlannerMcpOptions): McpServer {
  const server = new McpServer({ name: 'capacity-planner', version: '1.0.0' }, { instructions: GUARDRAILS });
  const context = async (): Promise<ToolContext> => ({
    dataset: await options.datasets.getDataset(),
    epicId: options.epicId,
    principal: options.principal,
    flags: { writeBack: false }
  });

  for (const tool of options.registry.list(options.principal).filter((entry) => entry.access === 'READ')) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.input as z.ZodObject,
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      async (args: unknown) => {
        try {
          const result = await options.registry.invoke(tool.name, args, await context());
          return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
        } catch (error) {
          const message = error instanceof ToolError ? error.message : 'The planner could not complete this request.';
          return { isError: true, content: [{ type: 'text' as const, text: message }] };
        }
      }
    );
  }

  server.registerResource(
    'team-plan',
    new ResourceTemplate('planner://teams/{teamId}/plan', { list: undefined }),
    {
      title: 'Validated delivery assessment',
      description: 'Decision, evidence, schedule and recovery plan for the team',
      mimeType: 'application/json'
    },
    async (uri, variables) => {
      const ctx = await context();
      if (String(variables.teamId) !== ctx.dataset.teamId) throw new Error('Unknown team.');
      const assessment = await options.registry.invoke('assess_delivery_date', {}, ctx);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(assessment, null, 2) }] };
    }
  );
  server.registerResource(
    'data-health',
    'planner://data-health',
    { title: 'Data freshness and source health', mimeType: 'application/json' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await options.registry.invoke('get_data_freshness', {}, await context()), null, 2)
        }
      ]
    })
  );

  server.registerPrompt(
    'weekly-status',
    {
      title: 'Weekly delivery status',
      description: 'Manager-ready weekly status for the epic',
      argsSchema: { audience: z.string().optional() }
    },
    ({ audience }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Prepare a weekly delivery status${audience ? ` for ${audience}` : ''}. Call assess_delivery_date, calculate_delivery_risk and generate_recommendations, then summarise the decision, earliest completion, top three risks and the recovery plan with its trade-offs. ${GUARDRAILS}`
          }
        }
      ]
    })
  );
  server.registerPrompt(
    'delivery-review',
    {
      title: 'Review a delivery date',
      description: 'Assess a specific target date',
      argsSchema: { targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }
    },
    ({ targetDate }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Call assess_delivery_date with targetDate ${targetDate}. Explain the verdict, the capacity equation and what would change the answer. ${GUARDRAILS}`
          }
        }
      ]
    })
  );
  return server;
}
