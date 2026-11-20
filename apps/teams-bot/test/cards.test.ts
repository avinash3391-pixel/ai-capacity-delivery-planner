import { describe, expect, it } from 'vitest';
import type { AgentReply } from '@planner/intelligence';
import { alertCard, answerCard, approvalCard, digestCard } from '../src/cards.js';
import { principalForTeamsUser } from '../src/identity.js';

const decision: AgentReply = {
  text: '**Decision: AT RISK**\nCurrently the earliest calculable completion is Dec 21.\n\n**Date context**\n- As of: Nov 20, 2026 (2026-11-20)',
  threadId: 'conv-1',
  intent: 'DELIVERY_PLAN',
  usedModel: false,
  issues: [],
  verdict: 'AT_RISK'
};

describe('Teams cards', () => {
  it('summarises the week with dates, risks, forecast accuracy and feedback', () => {
    const card = digestCard(
      {
        week: '2026-W48',
        teamName: 'Team Phoenix',
        epicId: 'PDS-117632',
        targetDate: '2026-12-17',
        completionDate: '2026-12-21',
        health: 'AT_RISK',
        riskIndex: 62,
        shortfallHours: 12,
        risks: [{ severity: 'HIGH', message: 'React Native work is 12 h short.' }],
        recommendations: ['Defer TASK-3'],
        calibration: { status: 'OPTIMISTIC', predictions: 12, p85Coverage: 0.58 },
        feedback: { positive: 4, negative: 1 }
      },
      'https://planner.example.com'
    );
    const text = JSON.stringify(card);
    expect(text).toContain('Dec 21, 2026');
    expect(text).toContain('not a probability');
    expect(text).toContain('58% of 12 past forecasts');
    expect(text).toContain('treat dates with extra caution');
    expect(text).toContain('4 helpful, 1 not helpful');
  });
  it('leads with the decision and keeps evidence behind a Why? toggle', () => {
    const card = answerCard(decision) as unknown as {
      body: { text?: string; id?: string; isVisible?: boolean; color?: string }[];
      actions: { title: string; verb?: string }[];
    };
    expect(card.body[0]).toMatchObject({ text: 'Decision: AT RISK', color: 'Warning' });
    expect(card.body.find((element) => element.id === 'evidence')?.isVisible).toBe(false);
    expect(card.actions.map((action) => action.title)).toEqual([
      'Why?',
      'Recovery plan',
      '👍 Helpful',
      '👎 Not helpful'
    ]);
  });

  it('asks for explicit approval with approve and reject actions', () => {
    const card = approvalCard(
      {
        kind: 'APPROVAL',
        action: 'ADD_JIRA_COMMENT',
        tool: 'add_jira_comment',
        input: { workItemId: 'TASK-4', text: 'x' },
        summary: 'Add this comment to TASK-4.'
      },
      'conv-1'
    ) as unknown as { actions: { verb: string; data: { approved: boolean } }[] };
    expect(card.actions.map((action) => [action.verb, action.data.approved])).toEqual([
      ['approval', true],
      ['approval', false]
    ]);
  });

  it('caps alert lists and links to the dashboard', () => {
    const alerts = Array.from({ length: 8 }, (_, index) => ({ severity: 'HIGH', message: `Risk ${index}` }));
    const card = alertCard('Team Phoenix', alerts, 'https://dash.example.com') as unknown as {
      body: unknown[];
      actions: { type: string }[];
    };
    expect(card.body).toHaveLength(8);
    expect(card.actions.some((action) => action.type === 'Action.OpenUrl')).toBe(true);
  });
});

describe('Teams identity', () => {
  it('maps assigned roles and defaults safely', () => {
    const config = {
      teamId: 'phoenix',
      defaultRole: 'TEAM_LEAD' as const,
      assignments: { 'oid-1': ['MANAGER' as const] }
    };
    expect(principalForTeamsUser('oid-1', config)).toEqual({
      userId: 'oid-1',
      roles: ['MANAGER'],
      teamIds: ['phoenix']
    });
    expect(principalForTeamsUser('oid-2', config).roles).toEqual(['TEAM_LEAD']);
    expect(principalForTeamsUser(undefined, config).roles).toEqual(['VIEWER']);
  });
});
