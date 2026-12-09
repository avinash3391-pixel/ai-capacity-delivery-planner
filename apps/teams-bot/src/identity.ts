import type { Principal, Role } from '@planner/intelligence';

export interface TeamsIdentityConfig {
  defaultRole: Role;
  assignments: Record<string, Role[]>;
  teamId: string;
}

/** Teams users are identified by their Entra object id (aadObjectId); roles come from configured assignments. */
export function principalForTeamsUser(aadObjectId: string | undefined, config: TeamsIdentityConfig): Principal {
  const userId = aadObjectId ?? 'teams-anonymous';
  const roles = aadObjectId ? (config.assignments[aadObjectId] ?? [config.defaultRole]) : ['VIEWER' as const];
  const crossTeam = roles.some((role) => role === 'ADMIN' || role === 'PROGRAM');
  return { userId, roles, teamIds: crossTeam ? ['*'] : [config.teamId] };
}

export function relayAssistantScope(principal: Principal): 'program' | 'team' {
  return principal.roles.some((role) => role === 'ADMIN' || role === 'PROGRAM') ? 'program' : 'team';
}
