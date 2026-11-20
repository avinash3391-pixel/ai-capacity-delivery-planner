import { useState } from 'react';
import {
  Button,
  Dropdown,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Textarea,
  Title2
} from '@fluentui/react-components';
import { useMutation } from '@tanstack/react-query';
import { TEAM_ID } from '../api';
import { useApi } from '../hooks';
import { Markdown } from '../markdown';
import { formatDate, type AssistantReply, type ScenarioComparison } from '../types';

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
  return (
    <section aria-labelledby="scenarios-title">
      <Title2 as="h1" id="scenarios-title">
        Scenario planner
      </Title2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          simulate.mutate();
        }}
        style={{ display: 'grid', gap: 12, maxWidth: 480 }}
      >
        <Field label="Change">
          <Dropdown
            value={kinds.find((entry) => entry.value === kind)?.label}
            onOptionSelect={(_event, data) => setKind(data.optionValue as Kind)}
          >
            {kinds.map((entry) => (
              <Option key={entry.value} value={entry.value}>
                {entry.label}
              </Option>
            ))}
          </Dropdown>
        </Field>
        {kind === 'DEFER_WORK' && (
          <Field label="Work item id" required>
            <Input onChange={set('workItemId')} placeholder="TASK-3" />
          </Field>
        )}
        {kind === 'ADD_LEAVE' && (
          <>
            <Field label="Employee id" required>
              <Input onChange={set('employeeId')} placeholder="resource-b" />
            </Field>
            <Field label="Start date" required>
              <Input type="date" onChange={set('startDate')} />
            </Field>
            <Field label="End date" required>
              <Input type="date" onChange={set('endDate')} />
            </Field>
          </>
        )}
        {kind === 'SHIFT_DEPENDENCY' && (
          <>
            <Field label="Dependency id" required>
              <Input onChange={set('dependencyId')} placeholder="dep-pofc-api" />
            </Field>
            <Field label="Days (negative pulls it forward)" required>
              <Input type="number" onChange={set('days')} />
            </Field>
          </>
        )}
        <Button appearance="primary" type="submit" disabled={simulate.isPending}>
          Compare with baseline
        </Button>
      </form>
      {simulate.error && (
        <MessageBar intent="error">
          <MessageBarBody>{simulate.error.message}</MessageBarBody>
        </MessageBar>
      )}
      {result && (
        <Table aria-label="Scenario comparison" style={{ marginTop: 16 }}>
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
              <TableCell>Meets target</TableCell>
              <TableCell>{result.baseline.meetsTarget ? 'Yes' : 'No'}</TableCell>
              <TableCell>{result.scenario.meetsTarget ? 'Yes' : 'No'}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      )}
    </section>
  );
}

export function AssistantPage() {
  const api = useApi();
  const [message, setMessage] = useState('');
  const [threadId, setThreadId] = useState<string>();
  const [log, setLog] = useState<{ role: 'you' | 'planner'; text: string }[]>([]);
  const ask = useMutation({
    mutationFn: (text: string) => api.post<AssistantReply>('/v1/assistant/messages', { message: text, threadId }),
    onSuccess: (reply) => {
      setThreadId(reply.threadId);
      setLog((current) => [...current, { role: 'planner', text: reply.text }]);
    }
  });
  const decide = useMutation({
    mutationFn: (approved: boolean) => api.post<AssistantReply>('/v1/assistant/approvals', { threadId, approved }),
    onSuccess: (reply) => setLog((current) => [...current, { role: 'planner', text: reply.text }])
  });
  return (
    <section aria-labelledby="assistant-title">
      <Title2 as="h1" id="assistant-title">
        Planning assistant
      </Title2>
      <div role="log" aria-live="polite" style={{ display: 'grid', gap: 8, margin: '12px 0' }}>
        {log.map((entry, index) => (
          <div
            key={index}
            style={{
              background: entry.role === 'you' ? '#f3f2f1' : 'transparent',
              padding: 8,
              whiteSpace: entry.role === 'you' ? 'pre-wrap' : undefined
            }}
          >
            <strong>{entry.role === 'you' ? 'You' : 'Planner'}:</strong>{' '}
            {entry.role === 'you' ? entry.text : <Markdown text={entry.text} />}
          </div>
        ))}
      </div>
      {ask.data?.pendingApproval && (
        <div style={{ display: 'flex', gap: 8 }}>
          <Button appearance="primary" onClick={() => decide.mutate(true)}>
            Approve
          </Button>
          <Button onClick={() => decide.mutate(false)}>Reject</Button>
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!message.trim()) return;
          setLog((current) => [...current, { role: 'you', text: message }]);
          ask.mutate(message);
          setMessage('');
        }}
        style={{ display: 'grid', gap: 8, maxWidth: 720 }}
      >
        <Field label="Ask about delivery, capacity, skills or a what-if">
          <Textarea value={message} onChange={(_event, data) => setMessage(data.value)} />
        </Field>
        <Button type="submit" appearance="primary" disabled={ask.isPending}>
          Ask
        </Button>
      </form>
    </section>
  );
}
