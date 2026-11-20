import type { AvailabilityProvider, SkillProvider, WorkProvider } from './interfaces.js';
import { mockPlanningDataset } from '@planner/fixtures';

export class MockWorkProvider implements WorkProvider {
  async getWorkItems() {
    return structuredClone(mockPlanningDataset.workItems);
  }
  async getDependencies() {
    return structuredClone(mockPlanningDataset.dependencies);
  }
}

export class MockSkillProvider implements SkillProvider {
  async getEmployees() {
    return structuredClone(mockPlanningDataset.employees);
  }
}

export class MockAvailabilityProvider implements AvailabilityProvider {
  async getEmployeesWithAvailability() {
    return structuredClone(mockPlanningDataset.employees);
  }
}
