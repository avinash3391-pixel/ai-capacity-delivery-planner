import type { Dependency, Employee, PortfolioItem, WorkItem } from '@planner/domain';

export interface WorkProvider {
  getWorkItems(): Promise<WorkItem[]>;
  getDependencies(): Promise<Dependency[]>;
}

export interface SkillProvider {
  getEmployees(): Promise<Employee[]>;
}

export interface AvailabilityProvider {
  getEmployeesWithAvailability(): Promise<Employee[]>;
}

export interface PortfolioProvider {
  getPortfolioItems(): Promise<PortfolioItem[]>;
}
