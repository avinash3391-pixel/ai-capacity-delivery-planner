import '@planner/platform/load-env';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { parseArgs } from 'node:util';
import { CapacityPlannerAgent, ToolError } from '@planner/intelligence';

const usage = `Usage:
  planner                              interactive assistant
  planner --ask "<question>"           one answer, then exit
  planner --list-tools                 planning tools with input schemas (JSON)
  planner --tool <name> [--input '<json>']   run one read-only tool and print JSON`;

const { values } = parseArgs({
  options: {
    ask: { type: 'string' },
    tool: { type: 'string' },
    input: { type: 'string', default: '{}' },
    'list-tools': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false }
  }
});

const planner = new CapacityPlannerAgent();

if (values.help) {
  console.log(usage);
} else if (values['list-tools']) {
  console.log(JSON.stringify(planner.listTools(), null, 2));
} else if (values.tool) {
  let toolInput: unknown;
  try {
    toolInput = JSON.parse(values.input);
  } catch {
    console.error('--input must be valid JSON.');
    process.exit(2);
  }
  try {
    console.log(JSON.stringify(await planner.invokeTool(values.tool, toolInput), null, 2));
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    console.error(`${error.code}: ${error.message}`);
    process.exit(1);
  }
} else if (values.ask) {
  console.log(await planner.respond(values.ask));
} else {
  const rl = createInterface({ input, output });
  console.log('\nAI Capacity & Delivery Planner — Local CLI');
  console.log('Type "help" for examples or "exit" to quit. Run with --help for tool mode.\n');
  while (true) {
    const message = await rl.question('You > ');
    if (message.trim().toLowerCase() === 'exit') break;
    console.log(`\nPlanner >\n${await planner.respond(message)}\n`);
  }
  rl.close();
}
