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
const planningInputNames = new Set([
  'planningStartDate',
  'planningEndDate',
  'hoursPerWorkday',
  'workdaysPerWeek',
  'targetDate',
  'currentSprintName'
]);

type ReplyPresentation = NonNullable<AgentReply['presentation']>;
type ReplyKpi = NonNullable<ReplyPresentation['kpis']>[number];
type ReplyChart = NonNullable<ReplyPresentation['charts']>[number];
type ReplyForm = NonNullable<ReplyPresentation['forms']>[number];
type ReplyFormField = ReplyForm['fields'][number];

type PresentationTable = NonNullable<ReplyPresentation['tables']>[number];
const MAX_TABLE_ROWS = 20;
const MAX_CHART_POINTS = 12;
const kpiToneColor: Record<NonNullable<ReplyKpi['tone']>, string> = {
  positive: 'Good',
  neutral: 'Default',
  warning: 'Warning',
  danger: 'Attention'
};
const chartToneColor: Record<NonNullable<ReplyKpi['tone']>, string> = {
  positive: 'good',
  neutral: 'categoricalBlue',
  warning: 'warning',
  danger: 'attention'
};

const kpiColumns = (values: Pick<ReplyKpi, 'label' | 'value' | 'detail' | 'tone'>[]) => ({
  type: 'ColumnSet',
  spacing: 'Medium',
  columns: values.map(({ label, value, detail, tone }) => ({
    type: 'Column',
    width: 'stretch',
    items: [
      text(label, { isSubtle: true, size: 'Small' }),
      text(value, { weight: 'Bolder', size: 'Medium', wrap: true, color: kpiToneColor[tone ?? 'neutral'] }),
      ...(detail ? [text(detail, { isSubtle: true, size: 'Small' })] : [])
    ]
  }))
});

const kpiRows = (presentation: ReplyPresentation) =>
  (presentation.kpis ?? []).reduce<ReplyKpi[][]>((rows, kpi, index) => {
    const rowIndex = Math.floor(index / 4);
    (rows[rowIndex] ??= []).push(kpi);
    return rows;
  }, []);

const tableCell = (cell: PresentationTable['rows'][number][number], jiraBaseUrl?: string) => {
  const url =
    cell.url ??
    (cell.jiraKey && jiraBaseUrl && !/MOB|CAP|API/.test(cell.jiraKey)
      ? `${jiraBaseUrl.replace(/\/+$/, '')}/browse/${encodeURIComponent(cell.jiraKey)}`
      : undefined);
  const action = cell.action
    ? {
        type: 'Action.Execute',
        title: cell.text,
        tooltip: cell.action.label,
        verb: 'manager_edit',
        style: cell.action.destructive ? 'destructive' : 'default',
        data: cell.action.request
      }
    : url
      ? { type: 'Action.OpenUrl', title: cell.text, url }
      : undefined;
  return {
    type: 'TableCell',
    items: action ? [{ type: 'ActionSet', actions: [action] }] : [text(cell.text, { size: 'Small' })]
  };
};

const presentationTable = (table: PresentationTable, jiraBaseUrl?: string) => ({
  type: 'Table',
  showGridLines: true,
  columns: table.columns.map((_column, index) => ({
    width:
      table.title === 'Relay Jira assignments'
        ? ([3, 1.6, 1.2, 0.8][index] ?? 1)
        : index === 1 && table.columns.length > 3
          ? 3
          : 1
  })),
  rows: [
    {
      type: 'TableRow',
      cells: table.columns.map((column) => ({
        type: 'TableCell',
        items: [text(column, { weight: 'Bolder', size: 'Small' })]
      }))
    },
    ...table.rows.slice(0, MAX_TABLE_ROWS).map((row) => ({
      type: 'TableRow',
      cells: row.map((cell) => tableCell(cell, jiraBaseUrl))
    }))
  ]
});

const hours = (value: number, unit: string) => `${Math.round(value * 10) / 10}${unit === '%' ? '%' : ` ${unit}`}`;

/** Teams chart elements, each with a FactSet fallback for clients that cannot draw charts. */
function chartElement(chart: ReplyChart) {
  if (chart.kind === 'gauge')
    return {
      type: 'Chart.Gauge',
      title: chart.title,
      value: chart.value,
      min: 0,
      max: chart.max,
      valueFormat: chart.unit === '%' ? 'Percentage' : 'Fraction',
      segments: [
        { legend: 'Done', size: chart.value, color: chartToneColor[chart.tone ?? 'positive'] },
        { legend: 'Remaining', size: Math.max(0, chart.max - chart.value), color: 'neutral' }
      ],
      fallback: { type: 'FactSet', facts: [{ title: chart.title, value: hours(chart.value, chart.unit) }] }
    };
  if (chart.kind === 'bar') {
    const points = chart.points.slice(0, MAX_CHART_POINTS);
    return {
      type: 'Chart.HorizontalBar',
      title: chart.title,
      data: points.map((point) => ({ x: point.label, y: point.value, color: chartToneColor[point.tone ?? 'neutral'] })),
      fallback: {
        type: 'FactSet',
        facts: points.map((point) => ({ title: point.label, value: hours(point.value, chart.unit) }))
      }
    };
  }
  const rows = chart.rows.slice(0, MAX_CHART_POINTS);
  return {
    type: 'Chart.HorizontalBar.Stacked',
    title: chart.title,
    data: rows.map((row) => ({
      title: row.label,
      data: row.values.map((value, index) => ({
        legend: chart.series[index] ?? `Series ${index + 1}`,
        value,
        color: index === 0 ? 'warning' : 'good'
      }))
    })),
    fallback: {
      type: 'FactSet',
      facts: rows.map((row) => ({
        title: row.label,
        value: row.values
          .map((value, index) => `${chart.series[index] ?? ''} ${hours(value, chart.unit)}`.trim())
          .join(' · ')
      }))
    }
  };
}

function formInput(formId: string, field: ReplyFormField) {
  const common = {
    id: `${formId}.${field.name}`,
    label: field.label,
    isRequired: field.required ?? false,
    ...(field.required ? { errorMessage: `${field.label} is required.` } : {}),
    ...(field.placeholder ? { placeholder: field.placeholder } : {})
  };
  if (field.type === 'choice')
    return {
      type: 'Input.ChoiceSet',
      ...common,
      style: 'filtered',
      ...(field.value ? { value: field.value } : {}),
      choices: (field.choices ?? []).map((choice) => ({ title: choice.label, value: choice.value }))
    };
  if (field.type === 'number')
    return {
      type: 'Input.Number',
      ...common,
      ...(field.value ? { value: Number(field.value) } : {}),
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.max !== undefined ? { max: field.max } : {})
    };
  return {
    type: field.type === 'date' ? 'Input.Date' : 'Input.Text',
    ...common,
    ...(field.value ? { value: field.value } : {})
  };
}

/** Each form lives in its own show-card, so required fields never block another form's submit. */
const formAction = (form: ReplyForm) => ({
  type: 'Action.ShowCard',
  title: form.title,
  card: {
    type: 'AdaptiveCard',
    body: [
      ...(form.description ? [text(form.description, { isSubtle: true, size: 'Small' })] : []),
      ...form.fields.map((field) => formInput(form.id, field))
    ],
    actions: [
      {
        type: 'Action.Execute',
        title: form.submitLabel,
        verb: 'manager_edit',
        style: 'positive',
        data: { ...form.fixed, kind: form.kind, formId: form.id }
      }
    ]
  }
});

const presentationBody = (presentation: ReplyPresentation | undefined, jiraBaseUrl?: string) => {
  if (!presentation) return [];
  return [
    ...(presentation.title ? [text(presentation.title, { weight: 'Bolder', size: 'Medium', spacing: 'Medium' })] : []),
    ...kpiRows(presentation).map(kpiColumns),
    ...(presentation.charts ?? []).map(chartElement),
    ...(presentation.tables ?? []).flatMap((table) => [
      text(table.title, { weight: 'Bolder', size: 'Medium', spacing: 'Medium' }),
      presentationTable(table, jiraBaseUrl),
      ...(table.rows.length > MAX_TABLE_ROWS
        ? [text(`Showing the first ${MAX_TABLE_ROWS} of ${table.rows.length} rows.`, { isSubtle: true, size: 'Small' })]
        : [])
    ]),
    ...(presentation.note ? [text(presentation.note, { isSubtle: true, size: 'Small' })] : [])
  ];
};

export function answerCard(reply: AgentReply, dashboardUrl?: string, jiraBaseUrl?: string): AdaptiveCard {
  const [headline = '', ...rest] = reply.text.split('\n');
  const reason = rest.find((line) => line.trim() && !line.startsWith('**')) ?? '';
  const evidence = rest.join('\n').trim();
  const isDecision = Boolean(reply.verdict);
  const collapsed = isDecision || Boolean(reply.presentation && evidence);
  return card(
    [
      text(headline.replace(/\*\*/g, ''), {
        weight: 'Bolder',
        size: 'Large',
        color: isDecision ? (verdictColor[reply.verdict ?? ''] ?? 'Default') : 'Default'
      }),
      ...(isDecision && reason ? [text(reason)] : []),
      ...presentationBody(reply.presentation, jiraBaseUrl),
      ...(reply.sprintEstimate
        ? [
            ...(!reply.presentation
              ? [
                  kpiColumns([
                    { label: 'P50 effort', value: `${reply.sprintEstimate.estimates.p50.requiredHours} h` },
                    {
                      label: 'Working days',
                      value: reply.sprintEstimate.estimates.p50.requiredWorkingDays?.toString() ?? 'Not schedulable'
                    },
                    {
                      label: 'P50 completion',
                      value: formatDisplayDate(reply.sprintEstimate.estimates.p50.completionDate, 'Not schedulable')
                    }
                  ])
                ]
              : []),
            {
              type: 'FactSet',
              facts: (['p25', 'p50', 'p75'] as const).map((key) => ({
                title: key.toUpperCase(),
                value: `${reply.sprintEstimate?.estimates[key].requiredHours} h · ${reply.sprintEstimate?.estimates[key].requiredWorkingDays ?? 'n/a'} days · ${formatDisplayDate(reply.sprintEstimate?.estimates[key].completionDate, 'not schedulable')}`
              }))
            },
            text(
              reply.sprintEstimate.calibration === 'CALIBRATED'
                ? 'Calibrated from similar completed work.'
                : 'Uncalibrated: some sprint items lack sufficient similar history.',
              { isSubtle: true, size: 'Small' }
            )
          ]
        : []),
      ...(reply.missingInputs?.length
        ? [
            text('Complete the missing planning inputs', { weight: 'Bolder', size: 'Medium', spacing: 'Medium' }),
            ...reply.missingInputs
              .filter((input) => planningInputNames.has(input.name))
              .map((input) =>
                input.type === 'number'
                  ? {
                      type: 'Input.Number',
                      id: input.name,
                      label: input.label,
                      value: input.currentValue,
                      isRequired: input.required
                    }
                  : {
                      type: input.type === 'date' ? 'Input.Date' : 'Input.Text',
                      id: input.name,
                      label: input.label,
                      value: input.currentValue,
                      isRequired: input.required
                    }
              )
          ]
        : []),
      {
        type: 'Container',
        id: 'evidence',
        isVisible: !collapsed,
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
      ...(collapsed
        ? [{ type: 'Action.ToggleVisibility', title: isDecision ? 'Why?' : 'Details', targetElements: ['evidence'] }]
        : []),
      ...(reply.missingInputs?.some((input) => planningInputNames.has(input.name))
        ? [
            {
              type: 'Action.Execute',
              title: 'Save planning inputs',
              verb: 'save_planning_inputs',
              style: 'positive',
              data: {
                targetWorkItemId: reply.missingInputs.find((input) => input.name === 'targetDate')?.subjectId,
                threadId: reply.threadId
              }
            }
          ]
        : []),
      ...(dashboardUrl && reply.sprintEstimate
        ? [{ type: 'Action.OpenUrl', title: 'Open graph & table', url: dashboardUrl }]
        : []),
      ...(reply.edit?.undoToken
        ? [
            {
              type: 'Action.Execute',
              title: 'Undo',
              verb: 'manager_edit',
              data: { kind: 'UNDO', token: reply.edit.undoToken }
            }
          ]
        : []),
      ...(reply.presentation?.forms ?? []).map(formAction),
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
      kpiColumns([
        { label: 'Target', value: formatDisplayDate(digest.targetDate) },
        { label: 'Completion', value: formatDisplayDate(digest.completionDate, 'not calculable') },
        { label: 'Risk index', value: `${digest.riskIndex}/100` },
        { label: 'Skill shortfall', value: `${digest.shortfallHours} h` }
      ]),
      text('Planning risk index is not a probability.', { isSubtle: true, size: 'Small' }),
      ...(digest.risks.length ? [text('Top risks', { weight: 'Bolder' })] : []),
      {
        type: 'FactSet',
        facts: digest.risks.map((risk) => ({ title: risk.severity, value: risk.message }))
      },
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
