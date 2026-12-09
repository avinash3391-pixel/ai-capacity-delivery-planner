import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../hooks';
import type {
  AllocationPreview,
  AssistantAnswer,
  CommandResult,
  ExchangeMatch,
  ExchangeView,
  ProgramPortfolioView,
  RelayPrincipal,
  RelayTeam,
  ScenarioPreview,
  WorkspaceView
} from './types';
import { useIdentity } from './identity';

export const relayKeys = {
  principal: (who: string) => ['relay', who, 'principal'] as const,
  teams: (who: string) => ['relay', who, 'teams'] as const,
  workspace: (who: string, teamId: string) => ['relay', who, 'workspace', teamId] as const,
  program: (who: string, sprint?: number) => ['relay', who, 'program', sprint ?? 'current'] as const,
  exchange: (who: string, sprint: number) => ['relay', who, 'exchange', sprint] as const,
  matches: (who: string, requestId: string) => ['relay', who, 'matches', requestId] as const
};

/** Query keys include the acting identity so switching manager never shows another person's cached view. */
export const useWho = () => {
  const { teamId, role } = useIdentity();
  return `${teamId}:${role}`;
};

export function useTeams() {
  const api = useApi();
  const who = useWho();
  return useQuery({ queryKey: relayKeys.teams(who), queryFn: () => api.get<RelayTeam[]>('/v1/relay/teams') });
}

export function usePrincipal() {
  const api = useApi();
  const who = useWho();
  return useQuery({ queryKey: relayKeys.principal(who), queryFn: () => api.get<RelayPrincipal>('/v1/me') });
}

export function useProgramPortfolio(sprint?: number) {
  const api = useApi();
  const who = useWho();
  return useQuery({
    queryKey: relayKeys.program(who, sprint),
    queryFn: () =>
      api.get<ProgramPortfolioView>(`/v1/relay/program/portfolio${sprint === undefined ? '' : `?sprint=${sprint}`}`)
  });
}

export function useWorkspace(teamId: string) {
  const api = useApi();
  const who = useWho();
  return useQuery({
    queryKey: relayKeys.workspace(who, teamId),
    queryFn: () => api.get<WorkspaceView>(`/v1/relay/teams/${teamId}/workspace`),
    enabled: Boolean(teamId)
  });
}

export function useExchange(sprint: number) {
  const api = useApi();
  const who = useWho();
  return useQuery({
    queryKey: relayKeys.exchange(who, sprint),
    queryFn: () => api.get<ExchangeView>(`/v1/relay/exchange?sprint=${sprint}`)
  });
}

export function useMatches(requestId: string | undefined) {
  const api = useApi();
  const who = useWho();
  return useQuery({
    queryKey: relayKeys.matches(who, requestId ?? ''),
    queryFn: () => api.get<ExchangeMatch[]>(`/v1/relay/exchange/requests/${requestId}/matches`),
    enabled: Boolean(requestId)
  });
}

let idempotencySeq = 0;
const idempotencyKey = () => `relay-${Date.now().toString(36)}-${(idempotencySeq++).toString(36)}`;

/** Team plan change with optimistic concurrency; the returned view refreshes every screen. */
export function useCommand(teamId: string) {
  const api = useApi();
  const queries = useQueryClient();
  const who = useWho();
  return useMutation({
    mutationFn: async ({
      command,
      expectedVersion
    }: {
      command: Record<string, unknown> & { kind: string };
      expectedVersion?: number;
    }) => api.post<CommandResult>(`/v1/relay/teams/${teamId}/commands`, { command, expectedVersion }, idempotencyKey()),
    onSuccess: (result) => {
      queries.setQueryData(relayKeys.workspace(who, teamId), result.view);
      void queries.invalidateQueries({ queryKey: ['relay', who, 'exchange'] });
      void queries.invalidateQueries({ queryKey: ['relay', who, 'matches'] });
    }
  });
}

export function useExchangeCommand() {
  const api = useApi();
  const queries = useQueryClient();
  const who = useWho();
  return useMutation({
    mutationFn: async ({
      command,
      expectedVersion
    }: {
      command: Record<string, unknown> & { kind: string };
      expectedVersion?: number;
    }) => api.post<{ label: string }>('/v1/relay/exchange/commands', { command, expectedVersion }, idempotencyKey()),
    onSuccess: () => {
      void queries.invalidateQueries({ queryKey: ['relay', who] });
    }
  });
}

export function useResetDemo() {
  const api = useApi();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ label: string }>('/v1/relay/demo/reset', {}),
    onSuccess: () => {
      void queries.invalidateQueries({ queryKey: ['relay'] });
    }
  });
}

export function useAllocationPreview(teamId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (overrides: { storyId: string; assigneeId?: string | null; sprintId?: number | null }[]) =>
      api.post<AllocationPreview>(`/v1/relay/teams/${teamId}/allocation/preview`, { overrides })
  });
}

export function useScenarioPreview(teamId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (input: { memberId: string; start: string; end: string; includeManual: boolean }) =>
      api.post<ScenarioPreview>(`/v1/relay/teams/${teamId}/scenario/preview`, input)
  });
}

export function useAssistant(teamId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (input: {
      question: string;
      sprint?: number;
      history?: { role: 'user' | 'assistant'; content: string }[];
    }) => api.post<AssistantAnswer>(`/v1/relay/teams/${teamId}/assistant`, input)
  });
}

export function useProgramAssistant() {
  const api = useApi();
  return useMutation({
    mutationFn: (input: {
      question: string;
      sprint?: number;
      history?: { role: 'user' | 'assistant'; content: string }[];
    }) => api.post<AssistantAnswer>('/v1/relay/program/assistant', input)
  });
}
