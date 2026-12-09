import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Principal, Role } from './tools.js';

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export type Authenticator = (headers: Record<string, string | string[] | undefined>) => Promise<Principal>;

const appRoles: Record<string, Role> = {
  'Planner.Admin': 'ADMIN',
  'Planner.Program': 'PROGRAM',
  'Planner.Manager': 'MANAGER',
  'Planner.TeamLead': 'TEAM_LEAD',
  'Planner.Viewer': 'VIEWER'
};

const header = (headers: Record<string, string | string[] | undefined>, name: string) => {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
};

export function resolvePrincipalTeamIds(
  roles: Role[],
  groups: string[],
  defaultTeamId: string,
  groupTeamMap: Record<string, string[]> = {}
) {
  if (roles.some((role) => role === 'ADMIN' || role === 'PROGRAM')) return ['*'];
  const mappedTeams = [...new Set(groups.flatMap((group) => groupTeamMap[group] ?? []))].filter((team) =>
    /^[\w-]{1,64}$/.test(team)
  );
  return mappedTeams.length ? mappedTeams : [defaultTeamId];
}

function principalFrom(
  userId: string,
  roles: Role[],
  groups: string[],
  defaultTeamId: string,
  groupTeamMap: Record<string, string[]> = {}
): Principal {
  const effective: Role[] = roles.length ? roles : ['VIEWER'];
  return {
    userId,
    roles: effective,
    teamIds: resolvePrincipalTeamIds(effective, groups, defaultTeamId, groupTeamMap),
    groups
  };
}

/** Validates Microsoft Entra ID access tokens (signature via JWKS, issuer, audience, expiry) and maps app roles. */
export function entraAuthenticator(options: {
  tenantId: string;
  audience: string;
  defaultTeamId: string;
  groupTeamMap?: Record<string, string[]>;
}): Authenticator {
  const jwks = createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${options.tenantId}/discovery/v2.0/keys`));
  return async (headers) => {
    const authorization = header(headers, 'authorization');
    if (!authorization?.startsWith('Bearer ')) throw new AuthError('A bearer token is required.');
    try {
      const { payload } = await jwtVerify(authorization.slice('Bearer '.length), jwks, {
        issuer: [
          `https://login.microsoftonline.com/${options.tenantId}/v2.0`,
          `https://sts.windows.net/${options.tenantId}/`
        ],
        audience: [options.audience, `api://${options.audience}`]
      });
      const userId = String(payload.oid ?? payload.sub ?? '');
      if (!userId) throw new AuthError('The token has no subject.');
      const roles = (Array.isArray(payload.roles) ? payload.roles : [])
        .map((role) => appRoles[String(role)])
        .filter((role): role is Role => Boolean(role));
      const groups = Array.isArray(payload.groups) ? payload.groups.map(String) : [];
      return principalFrom(userId, roles, groups, options.defaultTeamId, options.groupTeamMap);
    } catch (error) {
      throw error instanceof AuthError ? error : new AuthError('The bearer token is invalid or expired.');
    }
  };
}

/** Local development only: identity comes from x-dev-user / x-dev-roles / x-dev-teams headers. Refused in production by config. */
export function developmentAuthenticator(defaultTeamId: string): Authenticator {
  return async (headers) => {
    const roles = (header(headers, 'x-dev-roles') ?? 'MANAGER')
      .split(',')
      .map((role) => role.trim().toUpperCase())
      .filter((role): role is Role => ['ADMIN', 'PROGRAM', 'MANAGER', 'TEAM_LEAD', 'VIEWER'].includes(role));
    const principal = principalFrom(header(headers, 'x-dev-user') ?? 'dev-user', roles, [], defaultTeamId);
    const teams = header(headers, 'x-dev-teams')
      ?.split(',')
      .map((team) => team.trim())
      .filter((team) => /^[\w-]{1,64}$/.test(team));
    return teams?.length && !principal.teamIds.includes('*') ? { ...principal, teamIds: teams } : principal;
  };
}
