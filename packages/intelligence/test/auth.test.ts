import { describe, expect, it } from 'vitest';
import { resolvePrincipalTeamIds } from '../src/auth.js';

describe('Relay Entra team access', () => {
  it('maps signed-in group membership to only the allowed teams', () => {
    expect(
      resolvePrincipalTeamIds(['MANAGER'], ['group-phoenix', 'group-orion', 'unmapped-group'], 'phoenix', {
        'group-phoenix': ['phoenix'],
        'group-orion': ['orion', 'phoenix']
      })
    ).toEqual(['phoenix', 'orion']);
  });

  it('defaults to the configured home team when no group mapping is available', () => {
    expect(resolvePrincipalTeamIds(['MANAGER'], [], 'phoenix', {})).toEqual(['phoenix']);
  });

  it('grants organization scope only to program and admin roles', () => {
    expect(resolvePrincipalTeamIds(['PROGRAM'], [], 'phoenix', {})).toEqual(['*']);
    expect(resolvePrincipalTeamIds(['ADMIN'], [], 'phoenix', {})).toEqual(['*']);
    expect(resolvePrincipalTeamIds(['VIEWER'], [], 'phoenix', {})).toEqual(['phoenix']);
  });

  it('rejects malformed team IDs from group configuration', () => {
    expect(
      resolvePrincipalTeamIds(['MANAGER'], ['group'], 'phoenix', { group: ['valid-team', '../forged', 'space team'] })
    ).toEqual(['valid-team']);
  });
});
