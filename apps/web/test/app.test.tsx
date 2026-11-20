// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import { createMemoryDataPlatform } from '@planner/data';
import { CapacityPlannerAgent, createPlanningTools, developmentAuthenticator } from '@planner/intelligence';
import { buildServer } from '../../planning-api/src/server.js';
import { createApiClient } from '../src/api';
import { App } from '../src/App';
import { buildDependencyGraph } from '../src/pages/Dependencies';
import type { ScheduleResponse } from '../src/types';

// jsdom has no layout engine; Fluent UI reflow hooks only need the constructor to exist.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/** The dashboard is exercised against the real planning API (mock data), so response shapes cannot drift. */
function apiFetch(): typeof fetch {
  const datasets = new MockPlanningDatasetProvider();
  const { app } = buildServer({
    datasets,
    registry: createPlanningTools(),
    agent: new CapacityPlannerAgent(datasets, undefined, { models: null }),
    platform: createMemoryDataPlatform(),
    epicId: 'PDS-117632',
    authenticate: developmentAuthenticator('phoenix')
  });
  return async (input, init) => {
    const response = await app.inject({
      method: (init?.method ?? 'GET') as 'GET' | 'POST',
      url: String(input),
      headers: init?.headers as Record<string, string>,
      payload: init?.body as string | undefined
    });
    const headers = Object.entries(response.headers).map(([key, value]) => [key, String(value)] as [string, string]);
    return new Response(new Uint8Array(response.rawPayload), { status: response.statusCode, headers });
  };
}

function renderAt(path: string) {
  const client = createApiClient('', async () => undefined, apiFetch());
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App client={client} queryClient={queryClient} />
    </MemoryRouter>
  );
}

async function expectAccessible(container: HTMLElement) {
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

afterEach(cleanup);

describe('dashboard', () => {
  it('shows the validated decision, capacity equation and recovery actions', async () => {
    const { container } = renderAt('/');
    expect(await screen.findByText(/^Decision:/, {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('485 h')).toBeTruthy();
    expect(screen.getByText(/Driven by: .*TASK-3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export PowerPoint' })).toBeTruthy();
    await expectAccessible(container);
  });

  it('renders per-person capacity and the skill heatmap', async () => {
    const { container } = renderAt('/capacity');
    expect(await screen.findByRole('table', { name: 'Capacity by person' }, { timeout: 10_000 })).toBeTruthy();
    expect(await screen.findByRole('table', { name: 'Skill coverage heatmap' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('12 h short')).toBeTruthy();
    await expectAccessible(container);
  });

  it('compares a what-if scenario with the baseline', async () => {
    const { container } = renderAt('/scenarios');
    fireEvent.change(await screen.findByLabelText(/Work item id/, {}, { timeout: 10_000 }), {
      target: { value: 'TASK-3' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Compare with baseline' }));
    const table = await screen.findByRole('table', { name: 'Scenario comparison' }, { timeout: 10_000 });
    expect(table.textContent).toContain('Dec 21, 2026 (2026-12-21)');
    expect(table.textContent).toContain('Dec 17, 2026 (2026-12-17)');
    await expectAccessible(container);
  });

  it('shows the forecast range and how accurate past forecasts were', async () => {
    const { container } = renderAt('/forecast');
    expect(await screen.findByText(/Typical completion Dec 23, 2026/, {}, { timeout: 10_000 })).toBeTruthy();
    expect(await screen.findByText(/No completed epics yet/, {}, { timeout: 10_000 })).toBeTruthy();
    await expectAccessible(container);
  });

  it('answers assistant questions with grounded numbers', async () => {
    renderAt('/assistant');
    fireEvent.change(await screen.findByLabelText(/Ask about delivery/, {}, { timeout: 10_000 }), {
      target: { value: 'Can we deliver by Nov 30?' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.getByRole('log').textContent).toMatch(/Planner:.*not feasible/i), {
      timeout: 10_000
    });
  });

  it('builds the dependency map with critical-path edges', () => {
    const schedule: ScheduleResponse = {
      completionDate: '2026-12-21',
      criticalPath: ['TASK-3', 'TASK-4'],
      items: [
        { workItemId: 'TASK-3', employeeName: 'Resource B', waitingOn: [], isLate: false, isEpicWork: true },
        { workItemId: 'TASK-4', employeeName: 'Resource A', waitingOn: ['TASK-3'], isLate: true, isEpicWork: true }
      ]
    };
    const graph = buildDependencyGraph(schedule, []);
    expect(graph.nodes.map((node) => node.id)).toEqual(['TASK-3', 'TASK-4']);
    expect(graph.edges).toEqual([expect.objectContaining({ source: 'TASK-3', target: 'TASK-4', animated: true })]);
  });
});
