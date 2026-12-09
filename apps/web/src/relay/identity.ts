import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/** Local development identity: which team's manager the UI acts as. Ignored when Entra ID is configured. */
interface IdentityState {
  teamId: string;
  role: 'MANAGER' | 'PROGRAM' | 'VIEWER';
  setIdentity(teamId: string, role: IdentityState['role']): void;
}

export const useIdentity = create<IdentityState>()(
  persist(
    (set) => ({
      teamId: 'phoenix',
      role: 'MANAGER',
      setIdentity: (teamId, role) => set({ teamId, role })
    }),
    { name: 'relay-identity', storage: createJSONStorage(() => localStorage) }
  )
);

export function identityHeaders(): Record<string, string> {
  const { teamId, role } = useIdentity.getState();
  return { 'x-dev-user': `${teamId}-${role.toLowerCase()}`, 'x-dev-roles': role, 'x-dev-teams': teamId };
}

/** UI state shared across Relay screens. */
interface RelayUiState {
  sprintId?: number;
  exchangeSprint: number;
  programTeamId: string;
  setSprint(sprintId: number): void;
  setExchangeSprint(sprintId: number): void;
  setProgramTeamId(teamId: string): void;
}

export const ALL_PROGRAM_TEAMS = 'all-program-teams';

export const useRelayUi = create<RelayUiState>()((set) => ({
  exchangeSprint: 45,
  programTeamId: ALL_PROGRAM_TEAMS,
  setSprint: (sprintId) => set({ sprintId }),
  setExchangeSprint: (exchangeSprint) => set({ exchangeSprint }),
  setProgramTeamId: (programTeamId) => set({ programTeamId })
}));
