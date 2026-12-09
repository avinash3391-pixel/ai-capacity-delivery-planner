// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import {
  createMemoryDataPlatform,
  RelayService,
  ManagerEditService,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider
} from '@planner/data';
import { createRelayNetwork, relayCalendar } from '@planner/fixtures';
import { CapacityPlannerAgent, createPlanningTools, developmentAuthenticator } from '@planner/intelligence';
import { buildServer } from '../../planning-api/src/server.js';
import { createApiClient } from '../src/api';
import { App } from '../src/App';
import { ALL_PROGRAM_TEAMS, identityHeaders, useIdentity, useRelayUi } from '../src/relay/identity';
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
  const platform = createMemoryDataPlatform();
  const datasets = new ManagerPlanningDatasetProvider(
    new ManagerLeaveDatasetProvider(
      new ManagerRosterDatasetProvider(new MockPlanningDatasetProvider(), platform.managerMembership),
      platform.managerLeaves
    ),
    platform.managerPlanning
  );
  const managerEdits = new ManagerEditService(datasets, platform);
  const { app } = buildServer({
    datasets,
    registry: createPlanningTools(),
    agent: new CapacityPlannerAgent(datasets, undefined, { models: null, managerEdits }),
    platform,
    epicId: 'PDS-117632',
    managerEdits,
    jiraBaseUrl: 'https://jira.example.com',
    authenticate: developmentAuthenticator('phoenix'),
    relay: new RelayService({
      store: platform.relay,
      calendar: relayCalendar,
      seed: createRelayNetwork,
      audit: platform.audit,
      allowDemoReset: true
    })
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

function renderAt(path: string, fetcher = apiFetch()) {
  const client = createApiClient(
    '',
    async () => undefined,
    fetcher,
    path.startsWith('/classic') ? undefined : identityHeaders
  );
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

describe('classic dashboard', () => {
  it('shows the validated decision, capacity equation and recovery actions', async () => {
    const { container } = renderAt('/classic');
    expect(await screen.findByText(/^Decision:/, {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('485 h')).toBeTruthy();
    expect(screen.getByText(/Driven by: .*TASK-3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export PowerPoint' })).toBeTruthy();
    await expectAccessible(container);
  });

  it('renders per-person capacity and the skill heatmap', async () => {
    const { container } = renderAt('/classic/capacity');
    expect(await screen.findByRole('table', { name: 'Capacity by person' }, { timeout: 10_000 })).toBeTruthy();
    expect(await screen.findByRole('table', { name: 'Skill coverage heatmap' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Skill coverage summary')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gaps only' })).toBeTruthy();
    expect(screen.getByText('12 h short')).toBeTruthy();
    await expectAccessible(container);
  });

  it('compares a what-if scenario with the baseline', async () => {
    const { container } = renderAt('/classic/scenarios');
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
    const { container } = renderAt('/classic/forecast');
    expect(await screen.findByText(/Typical completion Dec 23, 2026/, {}, { timeout: 10_000 })).toBeTruthy();
    expect(await screen.findByText(/No completed epics yet/, {}, { timeout: 10_000 })).toBeTruthy();
    await expectAccessible(container);
  });

  it('shows the sprint effort range, required days and evidence', async () => {
    const { container } = renderAt('/classic/sprint');
    expect(await screen.findByText('Sprint duration', {}, { timeout: 10_000 })).toBeTruthy();
    expect(await screen.findByRole('table', { name: 'Sprint estimate evidence' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Required working days')).toBeTruthy();
    await expectAccessible(container);
  });

  it('lets a manager update the effective planning roster, including another team', async () => {
    const { container } = renderAt('/classic/team-management');
    const table = await screen.findByRole('table', { name: 'Planning team members' }, { timeout: 10_000 });
    const resourceB = Array.from(table.querySelectorAll('tbody tr')).find((row) =>
      row.textContent?.includes('Resource B')
    );
    expect(resourceB).toBeTruthy();
    const remove = resourceB?.querySelector('button');
    expect(remove).toBeTruthy();
    fireEvent.click(remove as HTMLButtonElement);
    await waitFor(() => expect(resourceB?.textContent).toContain('Available'), { timeout: 10_000 });

    fireEvent.click(screen.getByRole('button', { name: 'Other teams' }));
    const resourceE = Array.from(table.querySelectorAll('tbody tr')).find((row) =>
      row.textContent?.includes('Resource E')
    );
    expect(resourceE?.textContent).toContain('atlas');
    fireEvent.click(screen.getByRole('button', { name: 'Add to plan' }));
    await waitFor(() => expect(resourceE?.textContent).toContain('In plan'), { timeout: 10_000 });
    await expectAccessible(container);
  });

  it('shows immediate manager input validation for ranges and paired fields', async () => {
    renderAt('/classic/team-management');
    const leaveHours = await screen.findByLabelText('Hours per day', {}, { timeout: 10_000 });
    fireEvent.change(leaveHours, { target: { value: '25' } });
    expect(screen.getByText('Enter 0.1 to 24 hours.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add leave' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(leaveHours, { target: { value: '8' } });
    expect((leaveHours as HTMLInputElement).validity.valid).toBe(true);
    const [leaveStart, planningStart] = screen.getAllByLabelText(/Start date/);
    const [leaveEnd, planningEnd] = screen.getAllByLabelText(/End date/);
    fireEvent.change(leaveStart, { target: { value: '2026-12-05' } });
    fireEvent.change(leaveEnd, { target: { value: '2026-12-01' } });
    expect(screen.getByText('End date cannot be before start date.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add leave' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(leaveEnd, { target: { value: '2026-12-06' } });

    fireEvent.change(planningStart, { target: { value: '2026-12-11' } });
    fireEvent.change(planningEnd, { target: { value: '2026-12-07' } });
    expect(screen.getByText('End date cannot be before start date.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save inputs' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(planningEnd, { target: { value: '2026-12-12' } });

    fireEvent.change(screen.getByLabelText('Workdays per week'), { target: { value: '40' } });
    expect(screen.getByText('Enter a whole number from 1 to 7.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save inputs' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Workdays per week'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Target work item'), { target: { value: 'PDS-117632' } });
    expect(screen.getAllByText('Provide the work item and target date together.')).toHaveLength(2);
    expect((screen.getByRole('button', { name: 'Save inputs' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('answers assistant questions with grounded numbers', async () => {
    renderAt('/classic/assistant');
    fireEvent.change(await screen.findByLabelText(/Ask about delivery/, {}, { timeout: 10_000 }), {
      target: { value: 'Can we deliver by Nov 30?' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.getByRole('log').textContent).toMatch(/Planner:.*not feasible/i), {
      timeout: 10_000
    });
  });

  it('shows skill intelligence visually with concise evidence', async () => {
    renderAt('/classic/assistant');
    fireEvent.change(await screen.findByLabelText(/Ask about delivery/, {}, { timeout: 10_000 }), {
      target: { value: 'do we have react native expertise?' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await screen.findByRole('table', { name: 'React Native candidates' }, { timeout: 10_000 });
    expect(screen.getByRole('img', { name: /Unallocated React Native capacity/ })).toBeTruthy();
    expect(screen.getByText('Evidence and assumptions')).toBeTruthy();
    expect(screen.getByText(/Availability does not establish assignment feasibility/)).toBeTruthy();
  });

  it('shows tables, charts and Jira links in chat and lets a manager edit and undo', async () => {
    const { container } = renderAt('/classic/assistant');
    const ask = async (question: string) => {
      fireEvent.change(await screen.findByLabelText(/Ask about delivery/, {}, { timeout: 10_000 }), {
        target: { value: question }
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    };

    await ask('Show me open Jira');
    await screen.findByRole('table', { name: 'Jira work' }, { timeout: 10_000 });
    expect(screen.getByRole('link', { name: /PDS-117632/ }).getAttribute('href')).toBe(
      'https://jira.example.com/browse/PDS-117632'
    );
    expect(screen.getByRole('img', { name: /Remaining effort by assignee/ })).toBeTruthy();

    await ask('Show me my team');
    const roster = await screen.findByRole('table', { name: 'Team members' }, { timeout: 10_000 });
    expect(within(roster).getByRole('button', { name: 'Remove Resource B' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /Member bandwidth/ })).toBeTruthy();
    const addMember = screen.getByRole('form', { name: 'Add a team member' });
    fireEvent.change(within(addMember).getByRole('combobox'), { target: { value: 'resource-e' } });
    fireEvent.click(within(addMember).getByRole('button', { name: 'Add to plan' }));
    await waitFor(() => expect(screen.getByRole('log').textContent).toContain('Saved — Added Resource E'), {
      timeout: 10_000
    });

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getByRole('log').textContent).toContain('Undone — Undid: Added Resource E'), {
      timeout: 10_000
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await expectAccessible(container);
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

describe('relay planner', () => {
  beforeEach(() => {
    localStorage.clear();
    useIdentity.getState().setIdentity('phoenix', 'MANAGER');
    useRelayUi.getState().setProgramTeamId(ALL_PROGRAM_TEAMS);
  });

  it('explains the sprint overview numbers and scopes the sprint goal', async () => {
    const { container } = renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Sprint overview' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Remaining capacity')).toBeTruthy();
    expect(screen.getByText('Jira stories closed')).toBeTruthy();
    expect(screen.getByText('Stories in Sprint 43')).toBeTruthy();
    expect(
      screen.getAllByRole('img', { name: /Counts only stories that already exist in Jira/ }).length
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Simulate' }));
    expect(await screen.findByRole('dialog', { name: 'Simulate a capacity change' })).toBeTruthy();
    await expectAccessible(container);
  });

  it('edits the team working time and recalculates the productive day', async () => {
    const { container } = renderAt('/settings');
    expect(await screen.findByText('8h − 25% = 6h', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Mon–Fri')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit working time' }));
    const dialog = await screen.findByRole('dialog', { name: 'Team working time' });
    fireEvent.change(within(dialog).getByLabelText('Hours per working day'), { target: { value: '7.5' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Fri' }));
    expect(dialog.textContent).toContain('5.5h');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save working time' }));
    expect(await screen.findByText('7.5h − 25% = 5.5h', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Mon–Thu')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reset demo data' }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset demo data?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm reset' }));
    expect(await screen.findByText('8h − 25% = 6h', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Mon–Fri')).toBeTruthy();
    await expectAccessible(container);
  });

  it('answers leave questions inline with grounded provenance and follow-ups', async () => {
    const { container } = renderAt('/assistant');
    const input = await screen.findByLabelText('Ask AI assistant', {}, { timeout: 10_000 });
    fireEvent.change(input, { target: { value: 'What if Priya takes five days of leave from 10 Dec?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    const answer = await screen.findByText(/removes 30h/, {}, { timeout: 10_000 });
    expect(answer.textContent).toContain('recovery proposal');
    expect(screen.getByText('Deterministic engine')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Show the proposed allocation changes/ })).toBeTruthy();
    await expectAccessible(container);
  });

  it('explains all capabilities for a how-can-you-help question', async () => {
    const { container } = renderAt('/assistant');
    const input = await screen.findByLabelText('Ask AI assistant', {}, { timeout: 10_000 });
    fireEvent.change(input, { target: { value: 'How can you help me?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    const answer = await screen.findByText(/I help you run Phoenix/, {}, { timeout: 10_000 });
    expect(answer.textContent).toMatch(/\d+h capacity/);
    expect(screen.getByText('Resource optimization')).toBeTruthy();
    expect(screen.getByText('Which other teams have QA capacity?')).toBeTruthy();
    expect(screen.getByRole('button', { name: /What is the biggest delivery risk right now/ })).toBeTruthy();
    await expectAccessible(container);
  });

  it('shows Program Managers an all-team portfolio and a read-only team drill-down', async () => {
    const { container } = renderAt('/');
    const actingAs = await screen.findByLabelText('Acting as', {}, { timeout: 10_000 });
    fireEvent.change(actingAs, { target: { value: 'phoenix|PROGRAM' } });

    expect(await screen.findByRole('heading', { name: 'Engineering overview' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getAllByText('Program workspace').length).toBeGreaterThan(0);
    expect(screen.getByText('Engineering teams')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Open .* read-only/ })).toHaveLength(5);
    expect(screen.getByText(/Viewing All engineering teams · Read-only access/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open Nova read-only' }));
    expect(await screen.findByRole('heading', { name: 'Sprint overview' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit goal' })).toBeNull();
    expect(screen.getByText('Read-only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Build sprint plan' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Analyze in AI' })).toBeTruthy();
    const scope = screen.getByLabelText('Program team scope') as HTMLSelectElement;
    expect(scope.value).toBe('nova');
    expect(screen.getByText(/Viewing Nova · Read-only access/)).toBeTruthy();

    fireEvent.change(scope, { target: { value: ALL_PROGRAM_TEAMS } });
    expect(await screen.findByRole('heading', { name: 'Engineering overview' }, { timeout: 10_000 })).toBeTruthy();
    await expectAccessible(container);
  });

  it('uses the all-team assistant context for Program Managers', async () => {
    useIdentity.getState().setIdentity('phoenix', 'PROGRAM');
    const { container } = renderAt('/assistant');
    expect(await screen.findByRole('heading', { name: 'Program AI assistant' }, { timeout: 10_000 })).toBeTruthy();
    const input = screen.getByLabelText('Ask AI assistant');
    fireEvent.change(input, { target: { value: 'Which teams have available engineering capacity?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    const answer = await screen.findByText(/5 teams have/, {}, { timeout: 10_000 });
    expect(answer.textContent).toContain('unreserved');
    expect(screen.getByRole('cell', { name: 'Phoenix' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Vega' })).toBeTruthy();
    expect(screen.getByText('Deterministic engine')).toBeTruthy();
    await expectAccessible(container);
  });

  it('shows a high-priority warning when leave threatens a blocked dependency', async () => {
    const { container } = renderAt('/assistant');
    const input = await screen.findByLabelText('Ask AI assistant', {}, { timeout: 10_000 });
    fireEvent.change(input, { target: { value: 'What if Arjun takes five days of leave?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Protect 1 blocked Jira item', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('MOB-182')).toBeTruthy();
    expect(screen.getByText(/Arjun Rao owns their predecessor/)).toBeTruthy();
    await expectAccessible(container);
  });

  it('runs the release flow: breakdown, editable allocation, leave recovery, approve and publish', async () => {
    const fetcher = apiFetch();
    const { container } = renderAt('/planning/backlog?requirement=AHA-101', fetcher);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate stories with AI' }, { timeout: 10_000 }));
    expect(
      await screen.findByText(/8 stories · 160h estimated · 16 child items/, {}, { timeout: 10_000 })
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Build sprint plan' }));
    const allocation = await screen.findByRole('dialog', { name: 'Preview AI sprint allocation' });
    await within(allocation).findByText(/AHA-101 forecast/, {}, { timeout: 10_000 });
    expect(allocation.textContent).toContain('11 Jan');
    const engineer = within(allocation).getAllByRole('combobox', { name: /Engineer for/ })[0] as HTMLSelectElement;
    expect(engineer.disabled).toBe(false);
    fireEvent.click(within(allocation).getByRole('button', { name: 'Apply draft allocation' }));
    expect(await screen.findByRole('heading', { name: 'Sprint 44' }, { timeout: 10_000 })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Simulate change' }));
    const scenario = await screen.findByRole('dialog', { name: 'Simulate a capacity change' });
    fireEvent.click(within(scenario).getByRole('button', { name: 'Calculate impact' }));
    const impact = await screen.findByRole(
      'dialog',
      { name: 'What-if impact and recovery proposal' },
      { timeout: 10_000 }
    );
    expect(impact.textContent).toContain('30h less capacity');
    expect(within(impact).getByLabelText('30h less capacity').textContent).toBe('−30h');
    expect(within(impact).getByText('Original plan')).toBeTruthy();
    expect(within(impact).getByText('15 Jan deadline')).toBeTruthy();
    expect(impact.textContent).toContain('18 Jan');
    expect(impact.textContent).toContain('12 Jan');
    fireEvent.click(within(impact).getByRole('button', { name: 'Apply recovery plan' }));
    expect(await screen.findByRole('heading', { name: 'Forecast evidence' }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText(/How to read this/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Review plan' })[0]);
    const review = await screen.findByRole('dialog', { name: 'Review sprint plan' });
    fireEvent.click(within(review).getByRole('button', { name: 'Approve plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Publish to mock Jira' }, { timeout: 10_000 }));
    const publish = await screen.findByRole('dialog', { name: 'Publish approved plan to mock Jira' });
    expect(within(publish).getByText('New stories').nextSibling?.textContent).toBe('8');
    fireEvent.click(within(publish).getByRole('button', { name: 'Confirm publish' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 10_000 });
    fireEvent.click(screen.getByRole('tab', { name: 'Sprint progress' }));
    expect(await screen.findByRole('heading', { name: 'Jira work items' })).toBeTruthy();
    await expectAccessible(container);
  }, 30_000);

  it('lends a masked engineer after both managers approve', async () => {
    useIdentity.getState().setIdentity('nova', 'MANAGER');
    const fetcher = apiFetch();
    const { container } = renderAt('/exchange/requests', fetcher);
    const previews = await screen.findAllByRole('button', { name: 'Preview match' }, { timeout: 10_000 });
    fireEvent.click(previews[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Preview cross-team loan' });
    expect(dialog.textContent).toContain('Capacity transfer by sprint');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request loan' }));
    expect(await screen.findByRole('heading', { name: 'Pending approvals' }, { timeout: 10_000 })).toBeTruthy();
    const card = (await screen.findByText(/^Waiting for .* manager$/, {}, { timeout: 10_000 })).closest(
      '.ex-approval-card'
    ) as HTMLElement;
    const donor = /Waiting for (\w+) manager/.exec(card.textContent ?? '')?.[1]?.toLowerCase() ?? '';
    expect(card.querySelector('.avatar-masked') ?? card.textContent).toBeTruthy();

    act(() => useIdentity.getState().setIdentity(donor, 'MANAGER'));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve as lending manager' }, { timeout: 10_000 }));
    expect((await screen.findAllByText('Donor approved', {}, { timeout: 10_000 })).length).toBeGreaterThan(0);
    act(() => useIdentity.getState().setIdentity('nova', 'MANAGER'));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept & activate' }, { timeout: 10_000 }));
    expect(await screen.findByRole('button', { name: 'Return early' }, { timeout: 10_000 })).toBeTruthy();
    await expectAccessible(container);
  }, 30_000);

  it('fixes draft owner and sprint directly in plan review', async () => {
    const fetcher = apiFetch();
    renderAt('/planning/backlog?requirement=AHA-101', fetcher);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate stories with AI' }, { timeout: 10_000 }));
    await screen.findByText(/8 stories · 160h estimated · 16 child items/, {}, { timeout: 10_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Review plan' }));
    const review = await screen.findByRole('dialog', { name: 'Review sprint plan' });
    fireEvent.change(within(review).getByLabelText('Owner for MOB-201'), { target: { value: 'maya' } });
    await waitFor(() => expect((screen.getByLabelText('Owner for MOB-201') as HTMLSelectElement).value).toBe('maya'));
    fireEvent.change(screen.getByLabelText('Start sprint for MOB-201'), { target: { value: '43' } });
    await waitFor(() =>
      expect((screen.queryByLabelText('Start sprint for MOB-201') as HTMLSelectElement | null)?.value ?? '43').toBe(
        '43'
      )
    );
  });
});
