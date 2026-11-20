import { planningDatasetSchema, type PlanningDataset } from '@planner/domain';

/** Structural (schema) problems, as readable messages. */
export function validateDatasetSchema(dataset: unknown): string[] {
  const result = planningDatasetSchema.safeParse(dataset);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.') || 'dataset'}: ${issue.message}`);
}

/** Cross-record references that the schema cannot check. */
export function validateDatasetReferences(dataset: PlanningDataset): string[] {
  const issues: string[] = [];
  const employeeIds = new Set(dataset.employees.map((employee) => employee.id));
  const workItemIds = new Set(dataset.workItems.map((item) => item.id));
  const dependencyIds = new Set(dataset.dependencies.map((dependency) => dependency.id));
  const seen = new Set<string>();

  for (const item of dataset.workItems) {
    if (seen.has(item.id)) issues.push(`Work item ${item.id} appears more than once.`);
    seen.add(item.id);
    if (item.assignedEmployeeId && !employeeIds.has(item.assignedEmployeeId)) {
      issues.push(
        `${item.id} is assigned to ${item.assigneeName ?? item.assignedEmployeeId}, who is not in the team data.`
      );
    }
    if (item.parentWorkItemId && !workItemIds.has(item.parentWorkItemId)) {
      issues.push(`${item.id} references missing parent ${item.parentWorkItemId}.`);
    }
    for (const dependencyId of item.dependencyIds) {
      if (!dependencyIds.has(dependencyId) && !workItemIds.has(dependencyId)) {
        issues.push(`${item.id} references missing dependency ${dependencyId}.`);
      }
    }
    for (const blockerId of item.blockedByWorkItemIds ?? []) {
      if (!workItemIds.has(blockerId)) issues.push(`${item.id} is blocked by missing work item ${blockerId}.`);
    }
  }

  const employeeSeen = new Set<string>();
  for (const employee of dataset.employees) {
    if (employeeSeen.has(employee.id)) issues.push(`Employee ${employee.id} appears more than once.`);
    employeeSeen.add(employee.id);
  }
  return issues;
}
