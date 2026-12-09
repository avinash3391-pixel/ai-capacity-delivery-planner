import '@planner/platform/load-env';
import { createPlanningDatasetProvider } from '@planner/connectors';

if (!['real', 'hybrid'].includes(process.env.DATA_SOURCE?.toLowerCase() ?? '')) {
  console.error('Set DATA_SOURCE=real in .env before checking enterprise integrations.');
  process.exitCode = 1;
} else {
  try {
    const dataset = await createPlanningDatasetProvider().getDataset();
    const epicId = process.env.PLANNING_EPIC_ID;
    const epicFound = epicId ? dataset.workItems.some((item) => item.id === epicId) : false;
    const assignedEmployeeIds = new Set(
      dataset.workItems.flatMap((item) => (item.assignedEmployeeId ? [item.assignedEmployeeId] : []))
    );
    const employeeIds = new Set(dataset.employees.map((employee) => employee.id));
    const unmatchedAssignees = [...assignedEmployeeIds].filter((id) => !employeeIds.has(id));

    console.log('Enterprise integration check passed.');
    console.log(`Team: ${dataset.teamName} (${dataset.teamId})`);
    console.log(`Jira work items: ${dataset.workItems.length}`);
    console.log(`Jira dependencies: ${dataset.dependencies.length}`);
    console.log(`Workday employees: ${dataset.employees.length}`);
    if (process.env.AHA_ENABLED?.toLowerCase() === 'true') {
      const linkedFeatures = dataset.portfolioItems?.filter((item) => item.jiraIssueId).length ?? 0;
      console.log(`Aha! features: ${dataset.portfolioItems?.length ?? 0}`);
      console.log(`Aha! features linked to Jira: ${linkedFeatures}`);
    }
    console.log(`Primary epic found: ${epicFound ? 'yes' : 'no'}`);
    console.log(`Unmatched Jira assignee IDs: ${unmatchedAssignees.length}`);

    if (!epicFound) process.exitCode = 2;
    if (unmatchedAssignees.length) process.exitCode = 3;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Enterprise integration check failed: ${message}`);
    process.exitCode = 1;
  }
}
