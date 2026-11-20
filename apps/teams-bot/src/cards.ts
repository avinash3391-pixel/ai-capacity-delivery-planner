import type { WeeklyDigest } from '@planner/data';
import type { AgentReply, ApprovalRequest } from '@planner/intelligence';
import { formatDisplayDate } from '@planner/planning';

export type AdaptiveCard = Record<string, unknown> & { type: 'AdaptiveCard' };

const SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json';
const verdictColor: Record<string, string> = {
  FEASIBLE: 'Good',
  AT_RISK: 'Warning',
  NOT_FEASIBLE: 'Attention',
  NOT_ENOUGH_DATA: 'Default'
};

const card = (body: unknown[], actions: unknown[] = []): AdaptiveCard => ({
  type: 'AdaptiveCard',
  $schema: SCHEMA,
  version: '1.5',
  body,
  actions
});
const text = (value: string, extra: Record<string, unknown> = {}) => ({
  type: 'TextBlock',
  text: value,
  wrap: true,
  ...extra
});

/** Answer card: decision headline, the reason, and the full evidence behind a "Why?" toggle. */
export function answerCard(reply: AgentReply): AdaptiveCard {
  const [headline = '', ...rest] = reply.text.split('\n');
  const reason = rest.find((line) => line.trim() && !line.startsWith('**')) ?? '';
  const evidence = rest.join('\n').trim();
  const isDecision = Boolean(reply.verdict);
  return card(
    [
      text(headline.replace(/\*\*/g, ''), {
        weight: 'Bolder',
        size: 'Large',
        color: isDecision ? (verdictColor[reply.verdict ?? ''] ?? 'Default') : 'Default'
      }),
      ...(isDecision && reason ? [text(reason)] : []),
      {
        type: 'Container',
        id: 'evidence',
        isVisible: !isDecision,
        items: [text(isDecision ? evidence : rest.join('\n'))]
      },
      ...(reply.usedModel
        ? [
            text('Wording assisted by AI; every number and date was checked against the planning engine.', {
              isSubtle: true,
              size: 'Small'
            })
          ]
        : [])
    ],
    [
      ...(isDecision ? [{ type: 'Action.ToggleVisibility', title: 'Why?', targetElements: ['evidence'] }] : []),
      ...(isDecision
        ? [
            {
              type: 'Action.Execute',
              title: 'Recovery plan',
              verb: 'ask',
              data: { message: 'Recommend the best recovery plan' }
            }
          ]
        : []),
      {
        type: 'Action.Execute',
        title: '👍 Helpful',
        verb: 'feedback',
        data: { rating: 1, threadId: reply.threadId, intent: reply.intent }
      },
      {
        type: 'Action.Execute',
        title: '👎 Not helpful',
        verb: 'feedback',
        data: { rating: -1, threadId: reply.threadId, intent: reply.intent }
      }
    ]
  );
}

export function approvalCard(request: ApprovalRequest, threadId: string): AdaptiveCard {
  return card(
    [
      text('Approval needed', { weight: 'Bolder', size: 'Medium' }),
      text(request.summary),
      text('Nothing changes in Jira until you approve. The action is recorded in the audit log.', {
        isSubtle: true,
        size: 'Small'
      })
    ],
    [
      {
        type: 'Action.Execute',
        title: 'Approve',
        verb: 'approval',
        style: 'positive',
        data: { threadId, approved: true }
      },
      {
        type: 'Action.Execute',
        title: 'Reject',
        verb: 'approval',
        style: 'destructive',
        data: { threadId, approved: false }
      }
    ]
  );
}

export function alertCard(
  teamName: string,
  alerts: { severity: string; message: string }[],
  dashboardUrl?: string
): AdaptiveCard {
  return card(
    [
      text(`Delivery alert — ${teamName}`, { weight: 'Bolder', size: 'Medium', color: 'Attention' }),
      ...alerts.slice(0, 6).map((alert) => text(`• ${alert.severity}: ${alert.message}`)),
      ...(alerts.length > 6 ? [text(`…and ${alerts.length - 6} more.`, { isSubtle: true })] : [])
    ],
    [
      {
        type: 'Action.Execute',
        title: 'Show recovery plan',
        verb: 'ask',
        data: { message: 'Recommend the best recovery plan' }
      },
      ...(dashboardUrl ? [{ type: 'Action.OpenUrl', title: 'Open dashboard', url: dashboardUrl }] : [])
    ]
  );
}

export const asAttachment = (content: AdaptiveCard) => ({
  contentType: 'application/vnd.microsoft.card.adaptive',
  content
});

const calibrationText: Record<string, string> = {
  NO_OUTCOMES: 'No completed epics yet to check forecasts against.',
  INSUFFICIENT_HISTORY: 'Too few completed forecasts to judge accuracy yet.',
  WELL_CALIBRATED: 'Past forecasts have matched actual delivery well.',
  OPTIMISTIC: 'Past forecasts were too early; treat dates with extra caution.',
  PESSIMISTIC: 'Past forecasts were too late; dates have been conservative.'
};

export function digestCard(digest: WeeklyDigest, dashboardUrl?: string): AdaptiveCard {
  const coverage =
    digest.calibration.p85Coverage === undefined
      ? ''
      : ` ${Math.round(digest.calibration.p85Coverage * 100)}% of ${digest.calibration.predictions} past forecasts finished by their cautious date.`;
  return card(
    [
      text(`Weekly delivery digest — ${digest.teamName} (${digest.week})`, { weight: 'Bolder', size: 'Medium' }),
      text(
        `Target ${formatDisplayDate(digest.targetDate)}; earliest completion ${digest.completionDate ? formatDisplayDate(digest.completionDate) : 'not calculable'}. Planning risk index ${digest.riskIndex}/100 (not a probability); skill-aware shortfall ${digest.shortfallHours} h.`
      ),
      ...(digest.risks.length ? [text('Top risks', { weight: 'Bolder' })] : []),
      ...digest.risks.map((risk) => text(`• ${risk.severity}: ${risk.message}`)),
      ...(digest.recommendations.length ? [text('Suggested actions', { weight: 'Bolder' })] : []),
      ...digest.recommendations.map((title) => text(`• ${title}`)),
      text(`Forecast accuracy: ${calibrationText[digest.calibration.status] ?? digest.calibration.status}${coverage}`, {
        isSubtle: true
      }),
      text(
        `Assistant feedback this week: ${digest.feedback.positive} helpful, ${digest.feedback.negative} not helpful.`,
        {
          isSubtle: true
        }
      )
    ],
    [
      {
        type: 'Action.Execute',
        title: 'What changed?',
        verb: 'ask',
        data: { message: 'What are the biggest delivery risks?' }
      },
      ...(dashboardUrl ? [{ type: 'Action.OpenUrl', title: 'Open dashboard', url: dashboardUrl }] : [])
    ]
  );
}
