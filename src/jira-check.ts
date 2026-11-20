import 'dotenv/config';
import { JiraProvider } from './connectors/real-connectors.js';

const epicId = required('PLANNING_EPIC_ID');

try {
  const provider = new JiraProvider({
    baseUrl: required('JIRA_BASE_URL'),
    token: required('JIRA_API_TOKEN'),
    email: process.env.JIRA_EMAIL,
    jql: process.env.JIRA_JQL?.trim() || `key = "${epicId}" OR parent = "${epicId}"`,
    requiredSkillsField: process.env.JIRA_REQUIRED_SKILLS_FIELD,
    targetDateField: process.env.JIRA_TARGET_DATE_FIELD
  });
  const [workItems, dependencies] = await Promise.all([
    provider.getWorkItems(),
    provider.getDependencies()
  ]);
  const epicFound = workItems.some((item) => item.id === epicId);

  console.log('Jira integration check passed.');
  console.log(`Work items: ${workItems.length}`);
  console.log(`Dependencies: ${dependencies.length}`);
  console.log(`Primary epic found: ${epicFound ? 'yes' : 'no'}`);
  console.log(`Items with estimates: ${workItems.filter((item) => item.estimateHours > 0).length}`);
  console.log(`Items with remaining effort: ${workItems.filter((item) => item.remainingHours > 0).length}`);
  console.log(`Items with assignees: ${workItems.filter((item) => item.assignedEmployeeId).length}`);
  console.log(`Items with required skills: ${workItems.filter((item) => item.requiredSkills.length).length}`);
  console.log(`Items with target dates: ${workItems.filter((item) => item.targetDate !== 'unknown').length}`);

  if (process.argv.includes('--details')) {
    console.log('\nNormalized Jira work items:');
    console.log(JSON.stringify(workItems, null, 2));
    console.log('\nNormalized Jira dependencies:');
    console.log(JSON.stringify(dependencies, null, 2));
  }

  if (!epicFound) process.exitCode = 2;
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Jira integration check failed: ${message}`);
  process.exitCode = 1;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}