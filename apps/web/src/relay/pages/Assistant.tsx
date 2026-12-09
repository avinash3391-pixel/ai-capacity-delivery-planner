import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ScenarioDialog } from '../dialogs';
import { useAssistant, useProgramAssistant } from '../hooks';
import { useProgram, useRelay } from '../RelayApp';
import type { AssistantAnswer } from '../types';
import { Btn, Heading, Icon, Panel, errorMessage } from '../ui';

const PROMPTS = [
  'Which other teams have unused capacity?',
  'Who is working on what?',
  'Which Jira items are blocked?',
  'Show sprint carry-over',
  'Show my team’s bandwidth',
  'When can we deliver AHA-101?',
  'What if Priya takes five days of leave from 10 Dec?',
  'Can we approve and publish the plan?'
];

const PROGRAM_PROMPTS = [
  'Which teams are at risk of missing their delivery commitments?',
  'Which teams have available engineering capacity?',
  'Which technical skills are in short supply?',
  'Which dependencies could delay our program delivery?',
  'Can we fulfill upcoming requirements without extra headcount?',
  'Where can we improve resource utilization?'
];

type Message =
  { id: number; user: true; text: string } | { id: number; user: false; answer: AssistantAnswer; error?: boolean };

let messageSeq = 0;

export function ChatPanel({ compact, question }: { compact?: boolean; question?: { text: string; n: number } }) {
  const { teamId, view, sprint } = useRelay();
  const assistant = useAssistant(teamId);
  return (
    <ChatPanelView
      compact={compact}
      question={question}
      send={(input) => assistant.mutateAsync(input)}
      pending={assistant.isPending}
      context={`Team ${view.workspace.teamName} · ${sprint.name}`}
      sprintId={sprint.id}
      prompts={PROMPTS}
    />
  );
}

export function ProgramChatPanel({ compact, question }: { compact?: boolean; question?: { text: string; n: number } }) {
  const portfolio = useProgram();
  const assistant = useProgramAssistant();
  return (
    <ChatPanelView
      compact={compact}
      question={question}
      send={(input) => assistant.mutateAsync(input)}
      pending={assistant.isPending}
      context={`Engineering program · ${portfolio.sprint.name} · read-only`}
      sprintId={portfolio.sprint.id}
      prompts={PROGRAM_PROMPTS}
    />
  );
}

type AssistantInput = {
  question: string;
  sprint: number;
  history: { role: 'user' | 'assistant'; content: string }[];
};

function ChatPanelView({
  compact,
  question,
  send,
  pending,
  context,
  sprintId,
  prompts
}: {
  compact?: boolean;
  question?: { text: string; n: number };
  send(input: AssistantInput): Promise<AssistantAnswer>;
  pending: boolean;
  context: string;
  sprintId: number;
  prompts: string[];
}) {
  const navigate = useNavigate();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [scenario, setScenario] = useState<{ memberId: string; start: string; end: string }>();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [messages]);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || pending) return;
    setInput('');
    const history = messages.slice(-10).map((message) => ({
      role: (message.user ? 'user' : 'assistant') as 'user' | 'assistant',
      content: message.user ? message.text : message.answer.text
    }));
    setMessages((current) => [...current, { id: messageSeq++, user: true, text }]);
    try {
      const answer = await send({ question: text, sprint: sprintId, history });
      setMessages((current) => [...current, { id: messageSeq++, user: false, answer }]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        { id: messageSeq++, user: false, error: true, answer: { text: errorMessage(error), grounded: true } }
      ]);
    }
  };

  useEffect(() => {
    if (question) void ask(question.text);
    // Ask only when a new suggested question is picked.
  }, [question?.n]);

  const act = (action: NonNullable<AssistantAnswer['action']>) => {
    if (action.kind === 'navigate') navigate(action.target);
    else if (action.payload?.memberId && action.payload.start && action.payload.end)
      setScenario({ memberId: action.payload.memberId, start: action.payload.start, end: action.payload.end });
  };

  return (
    <section className={`panel chat-panel ${compact ? 'compact' : ''}`}>
      {!compact && (
        <div className="panel-head">
          <div className="row">
            <span className="ai-icon">
              <Icon name="ai" />
            </span>
            <div>
              <h2>Planning copilot</h2>
              <p className="section-note">{context} · answers come from the live planning engine</p>
            </div>
          </div>
          <Btn kind="ghost" icon="refresh" onClick={() => setMessages([])}>
            Clear
          </Btn>
        </div>
      )}
      <div className="chat-messages" aria-live="polite">
        {messages.length ? (
          messages.map((message) =>
            message.user ? (
              <div className="message user" key={message.id}>
                <div className="bubble">{message.text}</div>
              </div>
            ) : (
              <div className="message" key={message.id}>
                <span className="ai-icon">
                  <Icon name="ai" size={16} />
                </span>
                <div className={`bubble ${message.error ? 'callout-error' : ''}`}>
                  <p className="answer-text">{message.answer.text}</p>
                  {message.answer.table && (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            {message.answer.table.columns.map((column) => (
                              <th key={column}>{column}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {message.answer.table.rows.map((row) => (
                            <tr key={row.join('|')}>
                              {row.map((cell, index) => (
                                <td key={`${index}-${cell}`}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {message.answer.action && (
                    <Btn kind="ai" icon="arrow" onClick={() => message.answer.action && act(message.answer.action)}>
                      {message.answer.action.label}
                    </Btn>
                  )}
                  {message.answer.priorities?.map((priority) => (
                    <div
                      className="callout callout-error ai-priority"
                      key={`${priority.title}-${priority.jiraIds.join('-')}`}
                    >
                      <Icon name="alert" size={17} />
                      <div>
                        <strong>{priority.title}</strong>
                        <p>{priority.detail}</p>
                        <span>{priority.jiraIds.join(' · ')}</span>
                      </div>
                    </div>
                  ))}
                  {message.answer.followUps?.length ? (
                    <div className="chat-followups">
                      <span className="micro muted">Continue the analysis</span>
                      {message.answer.followUps.map((followUp) => (
                        <button type="button" className="prompt" key={followUp} onClick={() => void ask(followUp)}>
                          {followUp} <Icon name="arrow" size={12} />
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {message.answer.orchestration && (
                    <div className="answer-provenance">
                      <span>
                        <Icon name={message.answer.orchestration.usedModel ? 'ai' : 'shield'} size={12} />{' '}
                        {message.answer.orchestration.usedModel
                          ? 'AI-routed · engine-grounded'
                          : 'Deterministic engine'}
                      </span>
                      <span>{message.answer.orchestration.tools.join(' · ')}</span>
                      {message.answer.orchestration.fallbackReason && (
                        <span title={message.answer.orchestration.fallbackReason}>Validated fallback</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          )
        ) : (
          <div className="empty">
            <div className="big-icon">
              <Icon name="ai" size={30} />
            </div>
            <h3>What are we planning today?</h3>
            <p>
              Ask about capacity, delivery dates, blocked work, idle skills in other teams or a leave scenario. Every
              number comes from the same planning engine as your workspace.
            </p>
            {prompts.slice(0, 3).map((prompt) => (
              <button type="button" className="prompt" key={prompt} onClick={() => void ask(prompt)}>
                {prompt} <Icon name="arrow" size={13} />
              </button>
            ))}
          </div>
        )}
        {pending && <p className="small muted">Thinking…</p>}
        <div ref={end} />
      </div>
      <form
        className="chat-compose"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(input);
        }}
      >
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Ask about your sprint plan…"
          aria-label="Ask AI assistant"
        />
        <button className="btn primary" type="submit" aria-label="Send" disabled={!input.trim() || pending}>
          <Icon name="send" size={18} />
        </button>
      </form>
      <div className="micro muted chat-foot">
        Grounded answers · the assistant proposes; only authorized managers can make a change.
      </div>
      {scenario && <ScenarioDialog initial={scenario} onClose={() => setScenario(undefined)} />}
    </section>
  );
}

export function AssistantPage() {
  return (
    <>
      <Heading
        eyebrow="AI intelligence"
        title="AI assistant"
        sub="Ask, analyse and preview planning changes in one place."
      />
      <AssistantBody />
    </>
  );
}

export function ProgramAssistantPage() {
  const [seed, setSeed] = useState(0);
  const [question, setQuestion] = useState<{ text: string; n: number }>();
  return (
    <>
      <Heading
        eyebrow="Program intelligence"
        title="Program AI assistant"
        sub="Cross-team delivery, capacity, skill and risk analysis. Read-only by design."
      />
      <div className="chat-layout">
        <ProgramChatPanel key={seed} question={question} />
        <aside aria-label="Program assistant guidance">
          <Panel title="What the program AI can analyze" sub="All accessible teams · one grounded view">
            <div className="panel-body small">
              <ul className="ai-uses">
                <li>
                  <strong>Delivery risk</strong> — compare forecast and blocked-work pressure across teams.
                </li>
                <li>
                  <strong>Capacity</strong> — separate effective, scheduled and unreserved hours.
                </li>
                <li>
                  <strong>Skill balance</strong> — compare visible supply with open resource requests.
                </li>
                <li>
                  <strong>Optimization</strong> — identify safe exchange signals without moving or approving work.
                </li>
              </ul>
              <Btn kind="ghost" icon="refresh" onClick={() => setSeed((value) => value + 1)}>
                New conversation
              </Btn>
            </div>
          </Panel>
          <Panel title="Suggested program questions" sub="Click to ask">
            <div className="panel-body">
              {PROGRAM_PROMPTS.map((prompt) => (
                <button
                  type="button"
                  className="prompt"
                  key={prompt}
                  onClick={() => setQuestion((current) => ({ text: prompt, n: (current?.n ?? 0) + 1 }))}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </Panel>
        </aside>
      </div>
    </>
  );
}

function AssistantBody() {
  const [seed, setSeed] = useState(0);
  const [question, setQuestion] = useState<{ text: string; n: number }>();
  return (
    <div className="chat-layout">
      <ChatPanel key={seed} question={question} />
      <aside aria-label="Assistant guidance">
        <Panel title="What the AI does here" sub="Assistive, never autonomous">
          <div className="panel-body small">
            <ul className="ai-uses">
              <li>
                <strong>Story breakdown</strong> — turns an Aha! requirement into stories, estimates, skills and
                dependencies (validated before saving).
              </li>
              <li>
                <strong>Allocation proposal</strong> — a capacity-aware owner and sprint for each story; you can
                override any line.
              </li>
              <li>
                <strong>Recovery plans</strong> — compares original, impacted and recovered plans after leave.
              </li>
              <li>
                <strong>Capacity matching</strong> — finds idle skills in other teams and safe consolidation moves.
              </li>
              <li>
                <strong>Grounded Q&amp;A</strong> — answers use engine numbers only.
              </li>
            </ul>
            <Btn kind="ghost" icon="refresh" onClick={() => setSeed((value) => value + 1)}>
              New conversation
            </Btn>
          </div>
        </Panel>
        <Panel title="Suggested questions" sub="Click to ask">
          <div className="panel-body">
            {PROMPTS.map((prompt) => (
              <button
                type="button"
                className="prompt"
                key={prompt}
                onClick={() => setQuestion((current) => ({ text: prompt, n: (current?.n ?? 0) + 1 }))}
              >
                {prompt}
              </button>
            ))}
          </div>
        </Panel>
      </aside>
    </div>
  );
}
