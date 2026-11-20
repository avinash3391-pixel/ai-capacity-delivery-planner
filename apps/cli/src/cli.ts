import '@planner/platform/load-env';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { CapacityPlannerAgent } from '@planner/intelligence';

const planner = new CapacityPlannerAgent();
const rl = createInterface({ input, output });

console.log('\nAI Capacity & Delivery Planner — Local CLI Demo');
console.log('Type "help" for examples or "exit" to quit.\n');

while (true) {
  const message = await rl.question('You > ');
  if (message.trim().toLowerCase() === 'exit') break;
  console.log(`\nPlanner >\n${await planner.respond(message)}\n`);
}

rl.close();
