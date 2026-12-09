import { useState } from 'react';
import {
  Badge,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  TabList,
  Textarea,
  Title2,
  Tooltip
} from '@fluentui/react-components';
import {
  ArrowReset24Regular,
  ArrowUndo24Regular,
  Bot24Regular,
  BranchCompare24Regular,
  Calendar24Regular,
  Checkmark24Regular,
  Database24Regular,
  Dismiss24Regular,
  Person24Regular,
  Send24Regular,
  ShieldCheckmark24Regular,
  Sparkle24Regular,
  Warning24Regular
} from '@fluentui/react-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TEAM_ID } from '../api';
import { useApi, useTeamQuery } from '../hooks';
import { Markdown } from '../markdown';
import { PresentationView } from '../presentation';
import {
  formatDate,
  type Assessment,
  type AssistantReply,
  type ManagerActionRequest,
  type ReplyEdit,
  type ReplyPresentation,
  type ScenarioComparison
} from '../types';

type Kind = 'DEFER_WORK' | 'ADD_LEAVE' | 'SHIFT_DEPENDENCY';
const kinds: { value: Kind; label: string }[] = [
  { value: 'DEFER_WORK', label: 'Defer a work item' },
  { value: 'ADD_LEAVE', label: 'Add leave for a person' },
  { value: 'SHIFT_DEPENDENCY', label: 'Shift a dependency' }
];

export function ScenariosPage() {
  const api = useApi();
  const [kind, setKind] = useState<Kind>('DEFER_WORK');
  const [fields, setFields] = useState<Record<string, string>>({});
  const set = (name: string) => (_event: unknown, data: { value: string }) =>
    setFields((current) => ({ ...current, [name]: data.value }));
  const operation = () => {
    if (kind === 'DEFER_WORK') return { kind, workItemId: fields.workItemId };
    if (kind === 'ADD_LEAVE')
      return { kind, employeeId: fields.employeeId, startDate: fields.startDate, endDate: fields.endDate };
    return { kind, dependencyId: fields.dependencyId, days: Number(fields.days) };
  };
  const simulate = useMutation({
    mutationFn: () =>
      api.post<ScenarioComparison>(`/v1/teams/${TEAM_ID}/scenarios`, { operations: [operation()] }, crypto.randomUUID())
  });
  const result = simulate.data;
  const shift = result?.completionShiftDays ?? 0;
  const selected = kinds.find((entry) => entry.value === kind);
  return (
    <section className="scenarios-page" aria-labelledby="scenarios-title">
      <div className="page-heading">
        <div>
          <span className="page-eyebrow">What-if lab</span>
          <Title2 as="h1" id="scenarios-title">
            Scenario planner
          </Title2>
          <p>Change one delivery assumption and compare it against the unchanged baseline.</p>
        </div>
      </div>

      <div className="scenario-layout">
        <section className="panel scenario-builder" aria-labelledby="scenario-builder-title">
          <div className="panel-heading">
            <div>
              <span className="panel-eyebrow">Configure change</span>
              <h2 id="scenario-builder-title">{selected?.label}</h2>
            </div>
            <Badge appearance="outline">Preview only</Badge>
          </div>
          <TabList
            className="scenario-tabs"
            selectedValue={kind}
            onTabSelect={(_event, data) => setKind(data.value as Kind)}
            aria-label="Scenario change type"
          >
            {kinds.map((entry) => (
              <Tab key={entry.value} value={entry.value}>
                {entry.label}
              </Tab>
            ))}
          </TabList>
          <form
            className="scenario-form"
            onSubmit={(event) => {
              event.preventDefault();
              simulate.mutate();
            }}
          >
            {kind === 'DEFER_WORK' && (
              <Field label="Work item id" required hint="Move this item to a later release in the preview.">
                <Input
                  required
                  value={fields.workItemId ?? ''}
                  onChange={set('workItemId')}
                  placeholder="TASK-3"
                />
              </Field>
            )}
            {kind === 'ADD_LEAVE' && (
              <div className="scenario-field-grid">
                <Field label="Employee id" required>
                  <Input
                    required
                    value={fields.employeeId ?? ''}
                    onChange={set('employeeId')}
                    placeholder="resource-b"
                  />
                </Field>
                <Field label="Start date" required>
                  <Input
                    required
                    type="date"
                    value={fields.startDate ?? ''}
                    onChange={set('startDate')}
                  />
                </Field>
                <Field label="End date" required>
                  <Input required type="date" value={fields.endDate ?? ''} onChange={set('endDate')} />
                </Field>
              </div>
            )}
            {kind === 'SHIFT_DEPENDENCY' && (
              <div className="scenario-field-grid">
                <Field label="Dependency id" required>
                  <Input
                    required
                    value={fields.dependencyId ?? ''}
                    onChange={set('dependencyId')}
                    placeholder="dep-pofc-api"
                  />
                </Field>
                <Field label="Days (negative pulls it forward)" required>
                  <Input required type="number" value={fields.days ?? ''} onChange={set('days')} />
                </Field>
              </div>
            )}
            <Button appearance="primary" type="submit" icon={<BranchCompare24Regular />} disabled={simulate.isPending}>
              {simulate.isPending ? 'Comparing...' : 'Compare with baseline'}
            </Button>
          </form>
          {simulate.error && (
            <MessageBar intent="error">
              <MessageBarBody>{simulate.error.message}</MessageBarBody>
            </MessageBar>
          )}
          <div className="scenario-guardrail">
            <ShieldCheckmark24Regular />
            Simulations do not change enterprise work items or assignments.
          </div>
        </section>

        <aside className="panel scenario-explainer" aria-labelledby="scenario-impact-title">
          <span className="page-eyebrow">Impact checked</span>
          <h2 id="scenario-impact-title">What the engine recomputes</h2>
          <div className="scenario-checks">
            <span>
              <Calendar24Regular /> Earliest completion
            </span>
            <span>
              <Warning24Regular /> Qualified-skill shortfall
            </span>
            <span>
              <Checkmark24Regular /> Target feasibility
            </span>
            <span>
              <ShieldCheckmark24Regular /> High-severity risk count
            </span>
          </div>
          <p>Each result is deterministic and evaluated against the same planning evidence.</p>
        </aside>
      </div>

      {result ? (
        <section className="scenario-results" aria-labelledby="scenario-results-title">
          <div className={`scenario-outcome ${result.scenario.meetsTarget ? 'scenario-outcome--positive' : 'scenario-outcome--warning'}`}>
            <div>
              <span className="page-eyebrow">Scenario result</span>
              <h2 id="scenario-results-title">
                {result.scenario.meetsTarget ? 'This scenario meets the target.' : 'This scenario still misses the target.'}
              </h2>
              <p>
                {shift < 0
                  ? `Completion moves ${Math.abs(shift)} day${Math.abs(shift) === 1 ? '' : 's'} earlier.`
                  : shift > 0
                    ? `Completion moves ${shift} day${shift === 1 ? '' : 's'} later.`
                    : 'The completion date is unchanged.'}
              </p>
            </div>
            <Badge appearance="tint" color={result.scenario.meetsTarget ? 'success' : 'warning'}>
              {result.scenario.meetsTarget ? 'Meets target' : 'Needs another change'}
            </Badge>
          </div>
          <div className="scenario-comparison-cards">
            <div className="scenario-card scenario-card--baseline">
              <span>Baseline</span>
              <strong>{formatDate(result.baseline.completionDate)}</strong>
              <small>
                {result.baseline.shortfallHours} h short / {result.baseline.highRisks} high risks
              </small>
            </div>
            <div className="scenario-comparison-arrow" aria-hidden="true">
              <BranchCompare24Regular />
            </div>
            <div className="scenario-card scenario-card--scenario">
              <span>Scenario</span>
              <strong>{formatDate(result.scenario.completionDate)}</strong>
              <small>
                {result.scenario.shortfallHours} h short / {result.scenario.highRisks} high risks
              </small>
            </div>
          </div>
          <div className="panel table-scroll">
            <Table aria-label="Scenario comparison">
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>Measure</TableHeaderCell>
                  <TableHeaderCell>Baseline</TableHeaderCell>
                  <TableHeaderCell>Scenario</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>Earliest completion</TableCell>
                  <TableCell>{formatDate(result.baseline.completionDate)}</TableCell>
                  <TableCell>{formatDate(result.scenario.completionDate)}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Skill-aware shortfall</TableCell>
                  <TableCell>{result.baseline.shortfallHours} h</TableCell>
                  <TableCell>{result.scenario.shortfallHours} h</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>High-severity risks</TableCell>
                  <TableCell>{result.baseline.highRisks}</TableCell>
                  <TableCell>{result.scenario.highRisks}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Meets target</TableCell>
                  <TableCell>{result.baseline.meetsTarget ? 'Yes' : 'No'}</TableCell>
                  <TableCell>{result.scenario.meetsTarget ? 'Yes' : 'No'}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </section>
      ) : (
        <div className="scenario-empty">
          <BranchCompare24Regular />
          <div>
            <strong>Ready to compare</strong>
            <span>Choose a change, fill its evidence, then compare the recalculated plan.</span>
          </div>
        </div>
      )}
    </section>
  );
}

const assistantPrompts = [
  'Can we deliver POFC Mobile by December 17? ',
  'Show me my team',
  'Show me open Jira',
  'Who is on leave in the next 2 weeks?',
  'Edit planning settings',
  'Show bugs under epic PDS-117632'
];

interface ChatEntry {
  role: 'you' | 'planner';
  text: string;
  intent?: string;
  verdict?: string;
  usedModel?: boolean;
  issues?: string[];
  presentation?: ReplyPresentation;
  edit?: ReplyEdit;
}

function intentLabel(intent?: string): string | undefined {
  return intent
    ?.toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function StructuredReply({
  entry,
  presentation,
  busy,
  onAction
}: {
  entry: ChatEntry;
  presentation: ReplyPresentation;
  busy: boolean;
  onAction: (action: ManagerActionRequest, label: string) => void;
}) {
  const [headline = '', ...rest] = entry.text.split('\n');
  const details = rest.join('\n').trim();
  return (
    <div className="reply-answer">
      <div className="reply-answer__headline">
        <span aria-hidden="true"><Sparkle24Regular /></span>
        <div>
          <small>Planner finding</small>
          <Markdown text={headline} />
        </div>
      </div>
      <PresentationView presentation={presentation} busy={busy} onAction={onAction} />
      {details && (
        <details className="reply-explanation">
          <summary>
            <span><Database24Regular />Evidence and assumptions</span>
            <small>Full reasoning</small>
          </summary>
          <div className="reply-explanation__content">
            <Markdown text={details} />
          </div>
        </details>
      )}
    </div>
  );
}

export function AssistantPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const assessment = useTeamQuery<Assessment>('assessment');
  const [message, setMessage] = useState('');
  const [threadId, setThreadId] = useState<string>();
  const [log, setLog] = useState<ChatEntry[]>([]);
  const [undone, setUndone] = useState<string[]>([]);
  const [pendingApproval, setPendingApproval] = useState<AssistantReply['pendingApproval']>();
  const [missingInputs, setMissingInputs] = useState<AssistantReply['missingInputs']>();
  const [missingValues, setMissingValues] = useState<Record<string, string>>({});
  const appendReply = (reply: AssistantReply) => {
    setThreadId(reply.threadId);
    setPendingApproval(reply.pendingApproval);
    setMissingInputs(reply.missingInputs);
    setMissingValues({});
    setLog((current) => [
      ...current,
      {
        role: 'planner',
        text: reply.text,
        intent: reply.intent,
        verdict: reply.verdict,
        usedModel: reply.usedModel,
        issues: reply.issues,
        presentation: reply.presentation,
        edit: reply.edit
      }
    ]);
    if (reply.edit) void queryClient.invalidateQueries();
  };
  const ask = useMutation({
    mutationFn: (text: string) => api.post<AssistantReply>('/v1/assistant/messages', { message: text, threadId }),
    onSuccess: appendReply
  });
  const act = useMutation({
    mutationFn: (action: ManagerActionRequest) =>
      api.post<AssistantReply>('/v1/assistant/actions', { threadId, action }, crypto.randomUUID()),
    onSuccess: (reply, action) => {
      appendReply(reply);
      const token = action.token;
      if (action.kind === 'UNDO' && typeof token === 'string' && reply.edit?.undone)
        setUndone((current) => [...current, token]);
    }
  });
  const runAction = (action: ManagerActionRequest, label: string) => {
    if (act.isPending || ask.isPending) return;
    setLog((current) => [...current, { role: 'you', text: label }]);
    act.mutate(action);
  };
  const decide = useMutation({
    mutationFn: (approved: boolean) =>
      api.post<AssistantReply>('/v1/assistant/approvals', { threadId, approved }),
    onSuccess: appendReply
  });
  const saveMissing = useMutation({
    mutationFn: () => {
      const targetInput = missingInputs?.find((input) => input.name === 'targetDate');
      const body: Record<string, unknown> = { reason: 'Supplied while completing assistant planning request' };
      for (const input of missingInputs ?? []) {
        const value = missingValues[input.name] ?? input.currentValue;
        if (value === undefined || value === '') continue;
        body[input.name] = input.type === 'number' ? Number(value) : value;
      }
      if (targetInput?.subjectId) body.targetWorkItemId = targetInput.subjectId;
      return api.post(`/v1/teams/${TEAM_ID}/manager-overrides/planning`, body, crypto.randomUUID());
    },
    onSuccess: () => {
      setMissingInputs(undefined);
      setMissingValues({});
      ask.mutate('Recalculate the plan using the planning inputs I just supplied.');
    }
  });
  const send = (text: string) => {
    const clean = text.trim();
    if (!clean || ask.isPending || act.isPending) return;
    setLog((current) => [...current, { role: 'you', text: clean }]);
    ask.mutate(clean);
    setMessage('');
  };
  const reset = () => {
    setMessage('');
    setThreadId(undefined);
    setPendingApproval(undefined);
    setMissingInputs(undefined);
    setMissingValues({});
    setLog([]);
    setUndone([]);
    ask.reset();
    act.reset();
    decide.reset();
  };
  const data = assessment.data;

  return (
    <section className="assistant-page" aria-labelledby="assistant-title">
      <div className="page-heading assistant-heading">
        <div>
          <span className="page-eyebrow">Planning copilot</span>
          <Title2 as="h1" id="assistant-title">
            Ask the delivery planner
          </Title2>
          <p>Answers stay tied to the current plan, capacity and qualified skills.</p>
        </div>
        <Tooltip content="Start a new conversation" relationship="label">
          <Button
            appearance="secondary"
            icon={<ArrowReset24Regular />}
            onClick={reset}
            disabled={!log.length && !message}
          >
            New chat
          </Button>
        </Tooltip>
      </div>

      <div className="assistant-workspace">
        <div className="assistant-chat">
          <div className="assistant-chat__topline">
            <div>
              <span className="assistant-presence" aria-hidden="true" />
              <strong>Planner online</strong>
              <Badge appearance="outline">Grounded</Badge>
            </div>
            <span>{threadId ? 'Conversation in progress' : 'New conversation'}</span>
          </div>

          <div className="assistant-messages" role="log" aria-live="polite" aria-busy={ask.isPending || act.isPending}>
            {!log.length ? (
              <div className="assistant-empty">
                <span className="assistant-empty__icon" aria-hidden="true">
                  <Bot24Regular />
                </span>
                <span className="page-eyebrow">Current planning brief</span>
                <h2>
                  {data ? `${data.verdict === 'FEASIBLE' ? 'On track' : 'At risk'} for ${formatDate(data.evidence.plan.targetDate)}` : 'Loading the current plan'}
                </h2>
                <p>
                  {data
                    ? `${data.evidence.capacity.availableHours} h available, ${data.evidence.capacity.skillShortfallHours} h skill shortfall, and earliest completion ${formatDate(data.evidence.schedule.earliestCompletionDate)}.`
                    : 'The planner is loading the latest delivery evidence.'}
                </p>
                <div className="assistant-prompts" aria-label="Suggested questions">
                  {assistantPrompts.map((prompt) => (
                    <Button key={prompt} appearance="secondary" onClick={() => send(prompt)} disabled={ask.isPending}>
                      <Sparkle24Regular />
                      <span>{prompt}</span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              log.map((entry, index) => (
                <article className={`chat-message chat-message--${entry.role}`} key={`${entry.role}-${index}`}>
                  <span className="chat-message__avatar" aria-hidden="true">
                    {entry.role === 'you' ? <Person24Regular /> : <Bot24Regular />}
                  </span>
                  <div className="chat-message__content">
                    <div className="chat-message__header">
                      <strong>{entry.role === 'you' ? 'You' : 'Planner'}:</strong>
                      {entry.role === 'planner' && (
                        <div className="chat-message__metadata">
                          <Badge appearance="outline" color="brand">
                            {entry.usedModel ? 'Model-assisted' : 'Planning engine'}
                          </Badge>
                          {entry.verdict && <Badge appearance="tint">{entry.verdict.replaceAll('_', ' ')}</Badge>}
                          {intentLabel(entry.intent) && <span>{intentLabel(entry.intent)}</span>}
                        </div>
                      )}
                    </div>
                    <div className="chat-message__text">
                      {entry.role === 'you' ? (
                        entry.text
                      ) : entry.presentation ? (
                        <StructuredReply
                          entry={entry}
                          presentation={entry.presentation}
                          busy={ask.isPending || act.isPending}
                          onAction={runAction}
                        />
                      ) : (
                        <Markdown text={entry.text} />
                      )}
                    </div>
                    {entry.role === 'planner' && entry.edit?.undoToken && !undone.includes(entry.edit.undoToken) && (
                      <div className="chat-message__actions">
                        <Button
                          size="small"
                          icon={<ArrowUndo24Regular />}
                          disabled={act.isPending || ask.isPending}
                          onClick={() =>
                            runAction({ kind: 'UNDO', token: entry.edit?.undoToken }, `Undo: ${entry.edit?.summary ?? 'last change'}`)
                          }
                        >
                          Undo
                        </Button>
                        <span>Planner-only change · Jira and Workday unchanged</span>
                      </div>
                    )}
                    {entry.role === 'planner' && Boolean(entry.issues?.length) && (
                      <div className="chat-message__warning">
                        <Warning24Regular />
                        {entry.issues?.join(' ')}
                      </div>
                    )}
                  </div>
                </article>
              ))
            )}
            {(ask.isPending || act.isPending) && (
              <div className="chat-message chat-message--planner chat-message--thinking">
                <span className="chat-message__avatar" aria-hidden="true">
                  <Bot24Regular />
                </span>
                <Spinner size="tiny" label="Planner is checking delivery evidence" />
              </div>
            )}
          </div>

          {ask.error && (
            <MessageBar intent="error">
              <MessageBarBody>{ask.error.message}</MessageBarBody>
            </MessageBar>
          )}
          {act.error && (
            <MessageBar intent="error">
              <MessageBarBody>{act.error.message}</MessageBarBody>
            </MessageBar>
          )}
          {saveMissing.error && (
            <MessageBar intent="error">
              <MessageBarBody>{saveMissing.error.message}</MessageBarBody>
            </MessageBar>
          )}

          {missingInputs?.length ? (
            <form className="assistant-inputs" onSubmit={(event) => { event.preventDefault(); saveMissing.mutate(); }}>
              <div>
                <strong>Complete the missing planning inputs</strong>
                <span>The planner stopped rather than guessing values that change delivery.</span>
              </div>
              <div className="assistant-inputs__fields">
                {missingInputs.map((input) => (
                  <Field key={`${input.subjectId ?? ''}:${input.name}`} label={input.label} required={input.required}>
                    <Input
                      required={input.required}
                      type={input.type === 'date' ? 'date' : input.type === 'number' ? 'number' : 'text'}
                      value={missingValues[input.name] ?? String(input.currentValue ?? '')}
                      onChange={(_event, data) => setMissingValues((current) => ({ ...current, [input.name]: data.value }))}
                    />
                  </Field>
                ))}
              </div>
              <Button type="submit" appearance="primary" icon={<Checkmark24Regular />} disabled={saveMissing.isPending || ask.isPending}>
                Save and recalculate
              </Button>
            </form>
          ) : null}

          {pendingApproval && (
            <div className="assistant-approval">
              <div>
                <ShieldCheckmark24Regular />
                <span>
                  <strong>Approval required</strong>
                  <small>{pendingApproval.summary}</small>
                </span>
              </div>
              <div>
                <Button
                  appearance="primary"
                  icon={<Checkmark24Regular />}
                  disabled={decide.isPending}
                  onClick={() => decide.mutate(true)}
                >
                  Approve
                </Button>
                <Button icon={<Dismiss24Regular />} disabled={decide.isPending} onClick={() => decide.mutate(false)}>
                  Reject
                </Button>
              </div>
            </div>
          )}

          <form
            className="assistant-composer"
            onSubmit={(event) => {
              event.preventDefault();
              send(message);
            }}
          >
            <Field label="Ask about delivery, capacity, skills or a what-if" className="assistant-composer__field">
              <Textarea
                value={message}
                resize="vertical"
                rows={2}
                placeholder="Ask what changed, who can help, or how a scenario affects the date..."
                onChange={(_event, value) => setMessage(value.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    send(message);
                  }
                }}
              />
            </Field>
            <Button type="submit" appearance="primary" icon={<Send24Regular />} disabled={ask.isPending || !message.trim()}>
              Ask
            </Button>
          </form>
        </div>

        <aside className="assistant-context" aria-labelledby="assistant-context-title">
          <div className="assistant-context__header">
            <span className="page-eyebrow">Live context</span>
            <h2 id="assistant-context-title">Current evidence</h2>
          </div>
          {data ? (
            <>
              <div className={`assistant-context__verdict assistant-context__verdict--${data.verdict.toLowerCase()}`}>
                <span>Delivery decision</span>
                <strong>{data.verdict.replaceAll('_', ' ')}</strong>
                <small>Target {formatDate(data.evidence.plan.targetDate)}</small>
              </div>
              <div className="assistant-context__metrics">
                <div>
                  <Calendar24Regular />
                  <span>
                    <small>Earliest completion</small>
                    <strong>{formatDate(data.evidence.schedule.earliestCompletionDate)}</strong>
                  </span>
                </div>
                <div>
                  <Database24Regular />
                  <span>
                    <small>Available / needed</small>
                    <strong>
                      {data.evidence.capacity.availableHours} h / {data.evidence.capacity.requiredHours} h
                    </strong>
                  </span>
                </div>
                <div>
                  <Warning24Regular />
                  <span>
                    <small>Skill-aware gap</small>
                    <strong>{data.evidence.capacity.skillShortfallHours} h</strong>
                  </span>
                </div>
              </div>
              <div className="assistant-context__sources">
                <span>Evidence used</span>
                <Badge appearance="tint" color="brand">
                  Capacity
                </Badge>
                <Badge appearance="tint">Schedule</Badge>
                <Badge appearance="tint" color="warning">
                  Risks
                </Badge>
                <Badge appearance="tint">Skills</Badge>
              </div>
              <div className="assistant-context__guardrail">
                <ShieldCheckmark24Regular />
                <p>Jira writes need approval. Manager edits stay in the planner, are audited and can be undone for 24 hours.</p>
              </div>
            </>
          ) : (
            <Spinner label="Loading planning evidence" />
          )}
        </aside>
      </div>
    </section>
  );
}
