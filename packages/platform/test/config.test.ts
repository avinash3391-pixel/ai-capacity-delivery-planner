import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigurationError, findEnvironmentFile, loadConfig, loadEnvironment } from '../src/index.js';

const realModeEnvironment = {
  DATA_SOURCE: 'real',
  PLANNING_TEAM_ID: 'phoenix',
  PLANNING_TEAM_NAME: 'Team Phoenix',
  PLANNING_EPIC_ID: 'PDS-1',
  JIRA_BASE_URL: 'https://example.atlassian.net',
  JIRA_API_TOKEN: 'token',
  WORKDAY_TOKEN_URL: 'https://workday.example.com/token',
  WORKDAY_REPORT_URL: 'https://workday.example.com/report',
  WORKDAY_CLIENT_ID: 'client',
  WORKDAY_CLIENT_SECRET: 'secret'
};

describe('loadConfig', () => {
  it('provides safe defaults for the local mock demo', () => {
    const config = loadConfig({});

    expect(config.data).toEqual({ source: 'mock', mockScenario: 'baseline', cacheTtlSeconds: 300 });
    expect(config.port).toBe(3978);
    expect(config.teamsSkipAuth).toBe(false);
    expect(config.flags).toEqual(
      expect.objectContaining({ llm: false, writeBack: false, meetingLoad: false, ahaV3: true })
    );
    expect(config.jira).toBeUndefined();
  });

  it('treats blank values as unset and normalizes enum casing', () => {
    const config = loadConfig({ DATA_SOURCE: 'Mock', MOCK_SCENARIO: '   ', PLANNING_CAPACITY_GRANULARITY: 'daily' });

    expect(config.data.source).toBe('mock');
    expect(config.data.mockScenario).toBe('baseline');
  });

  it('accepts an optional fixed mock demo date and validates the calendar date', () => {
    expect(loadConfig({}).demoAsOfDate).toBeUndefined();
    expect(loadConfig({ DEMO_AS_OF_DATE: ' 2026-12-10 ' }).demoAsOfDate).toBe('2026-12-10');
    expect(() => loadConfig({ DEMO_AS_OF_DATE: '2026-02-30' })).toThrow('DEMO_AS_OF_DATE');
    expect(() => loadConfig({ DEMO_AS_OF_DATE: '10/12/2026' })).toThrow('DEMO_AS_OF_DATE');
  });

  it('restricts fixed demo dates to non-production, in-memory mock mode', () => {
    const date = { DEMO_AS_OF_DATE: '2026-12-10' };
    expect(() => loadConfig({ ...realModeEnvironment, ...date })).toThrow('DEMO_AS_OF_DATE');
    expect(() => loadConfig({ ...date, DATA_SOURCE: 'hybrid' })).toThrow('DEMO_AS_OF_DATE');
    expect(() => loadConfig({ ...date, DATA_STORE: 'postgres', DATABASE_URL: 'postgres://localhost/demo' })).toThrow(
      'DEMO_AS_OF_DATE'
    );
    expect(() => loadConfig({ ...date, NODE_ENV: 'production' })).toThrow('DEMO_AS_OF_DATE');
  });

  it('lists every missing setting required for real data mode', () => {
    let error: unknown;
    try {
      loadConfig({ DATA_SOURCE: 'real' });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConfigurationError);
    const issues = (error as ConfigurationError).issues.join('\n');
    expect(issues).toContain('PLANNING_EPIC_ID is required when DATA_SOURCE=real.');
    expect(issues).toContain('JIRA_API_TOKEN is required when DATA_SOURCE=real.');
    expect(issues).toContain('WORKDAY_CLIENT_SECRET is required when DATA_SOURCE=real.');
  });

  it('accepts hybrid mode with Jira but without Workday credentials', () => {
    const config = loadConfig({
      DATA_SOURCE: 'hybrid',
      PLANNING_TEAM_ID: 'phoenix',
      PLANNING_TEAM_NAME: 'Team Phoenix',
      PLANNING_EPIC_ID: 'PDS-120851',
      JIRA_BASE_URL: 'https://example.atlassian.net',
      JIRA_API_TOKEN: 'token'
    });

    expect(config.data.source).toBe('hybrid');
    expect(config.workday).toBeUndefined();
    expect(config.jira).toEqual(expect.objectContaining({ baseUrl: 'https://example.atlassian.net', token: 'token' }));
  });

  it('builds typed connector sections in real data mode', () => {
    const config = loadConfig({
      ...realModeEnvironment,
      AHA_ENABLED: 'true',
      AHA_BASE_URL: 'https://x.aha.io',
      AHA_API_TOKEN: 'a'
    });

    expect(config.jira).toEqual(expect.objectContaining({ baseUrl: 'https://example.atlassian.net', token: 'token' }));
    expect(config.workday).toEqual(expect.objectContaining({ defaultCapacityHours: 160 }));
    expect(config.aha).toEqual(expect.objectContaining({ baseUrl: 'https://x.aha.io' }));
  });

  it('requires both planning window dates in order', () => {
    expect(() => loadConfig({ PLANNING_WINDOW_START_DATE: '2026-11-20' })).toThrow('must be configured together');
    expect(() =>
      loadConfig({ PLANNING_WINDOW_START_DATE: '2026-12-20', PLANNING_WINDOW_END_DATE: '2026-12-01' })
    ).toThrow('must not be earlier');

    const config = loadConfig({
      PLANNING_WINDOW_START_DATE: '2026-11-20',
      PLANNING_WINDOW_END_DATE: '2026-12-17',
      PLANNING_CAPACITY_GRANULARITY: 'weekly'
    });
    expect(config.planning.window).toEqual({
      startDate: '2026-11-20',
      endDate: '2026-12-17',
      hoursPerWorkday: 8,
      workdaysPerWeek: 5,
      capacityGranularity: 'WEEKLY'
    });
  });

  it('rejects invalid dates, URLs, and booleans', () => {
    expect(() =>
      loadConfig({ PLANNING_WINDOW_START_DATE: '2026-02-30', PLANNING_WINDOW_END_DATE: '2026-03-01' })
    ).toThrow(ConfigurationError);
    expect(() => loadConfig({ JIRA_BASE_URL: 'not a url' })).toThrow(ConfigurationError);
    expect(() => loadConfig({ LLM_ENABLED: 'maybe' })).toThrow(ConfigurationError);
  });

  it('parses feature flags from common boolean spellings', () => {
    const config = loadConfig({
      LLM_ENABLED: 'yes',
      LLM_PROVIDER: 'openai',
      LLM_API_KEY: 'test-key',
      LLM_SPECIALIST_MODEL: 'gpt-test',
      FEATURE_WRITE_BACK: '1',
      FEATURE_AHA_V3: 'off'
    });

    expect(config.flags.llm).toBe(true);
    expect(config.llm).toMatchObject({ provider: 'openai', specialistModel: 'gpt-test' });
    expect(config.flags.writeBack).toBe(true);
    expect(config.flags.ahaV3).toBe(false);
  });

  it('requires model settings when the LLM is enabled', () => {
    expect(() => loadConfig({ LLM_ENABLED: 'true' })).toThrow('LLM_SPECIALIST_MODEL is required');
    expect(() => loadConfig({ LLM_ENABLED: 'true', LLM_SPECIALIST_MODEL: 'gpt' })).toThrow('LLM_ENDPOINT is required');
  });

  it('loads an Entra group-to-team map for Relay multi-team access', () => {
    const config = loadConfig({
      ENTRA_TENANT_ID: 'tenant',
      ENTRA_API_AUDIENCE: 'planner-api',
      ENTRA_GROUP_TEAM_MAP: '{"group-a":["phoenix"],"group-b":["orion"]}'
    });
    expect(config.api.entra).toMatchObject({
      tenantId: 'tenant',
      audience: 'planner-api',
      groupTeamMap: { 'group-a': ['phoenix'], 'group-b': ['orion'] }
    });
  });

  it('rejects an invalid Entra group-to-team map', () => {
    expect(() => loadConfig({ ENTRA_GROUP_TEAM_MAP: '{"group":"phoenix"}' })).toThrow(
      'ENTRA_GROUP_TEAM_MAP must map Entra group IDs to arrays of team IDs.'
    );
  });
});

describe('loadEnvironment', () => {
  const touchedKeys = ['PLANNER_TEST_ONLY_A', 'PLANNER_TEST_ONLY_B'];

  afterEach(() => {
    for (const key of touchedKeys) Reflect.deleteProperty(process.env, key);
  });

  it('finds the nearest .env file in a parent directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'planner-env-'));
    writeFileSync(join(root, '.env'), 'PLANNER_TEST_ONLY_A=from-file\n');

    expect(findEnvironmentFile(join(root, 'does', 'not', 'exist'))).toBe(join(root, '.env'));
  });

  it('loads values without overriding variables that are already set', () => {
    const root = mkdtempSync(join(tmpdir(), 'planner-env-'));
    const path = join(root, '.env');
    writeFileSync(path, 'PLANNER_TEST_ONLY_A=from-file\nPLANNER_TEST_ONLY_B=from-file\n');
    process.env.PLANNER_TEST_ONLY_B = 'from-process';

    const result = loadEnvironment({ path });

    expect(process.env.PLANNER_TEST_ONLY_A).toBe('from-file');
    expect(process.env.PLANNER_TEST_ONLY_B).toBe('from-process');
    expect(result.loadedKeys).toEqual(['PLANNER_TEST_ONLY_A']);
  });
});
