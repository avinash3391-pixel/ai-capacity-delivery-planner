# Intelligence: assistant, tools, models, guardrails and knowledge

`@planner/intelligence` turns a question into tool calls against the deterministic engine and produces a safe answer. `@planner/knowledge` adds cited, permission-aware retrieval. Everything works with **no model configured** (`LLM_ENABLED=false`); models only add routing for ambiguous questions, what-if extraction and wording.

## Assistant graph (LangGraph)

`createPlannerGraph()` (`graph.ts`) runs these nodes for each turn:

| Node | What it does |
| --- | --- |
| `guard` | Screens the user's message with a prompt shield (Azure AI Content Safety Prompt Shields when configured, otherwise `HeuristicPromptShield`). Detected attacks are refused. |
| `route` | Rules first (`detectIntent`, `routeConfidence`, `extractDates`), then follow-up memory from the thread. A model supervisor runs only if the question is still ambiguous. |
| `act` | Specialists (`specialists.ts`) call tools through the registry **as the caller's principal**. |
| `approval` | Write tools pause the graph with a LangGraph `interrupt`. `resolveApproval(threadId, {approved, approverId})` resumes or cancels it. |
| `compose` | The deterministic renderer writes the canonical answer. If a model is configured, it may reword the text; pseudonymized names and spotlighted untrusted text go in. |
| `validate` | The grounding gate and output policy check the text. Any violation falls back to the canonical deterministic answer. |

Per-turn state uses explicit nulls so nothing leaks between turns. Conversation state lives in a LangGraph checkpointer: in memory locally, `PostgresSaver` when `DATA_STORE=postgres`. Thread ids are channel-specific; the API prefixes them with the user id so threads can't be shared.

`CapacityPlannerAgent` (`service.ts`) is the entry point: `respond`, `respondDetailed` (text, intent, routedBy, usedModel, issues, verdict, pendingApproval), `resolveApproval`, `listTools` and `invokeTool` (direct read-only tool calls for the CLI and automation; writes stay disabled there). `defaultEpicId(config)` makes every channel plan the same epic.

### Intents

`DELIVERY_PLAN`, `DELIVERY_FORECAST`, `CAPACITY`, `SPRINT_BANDWIDTH`, `WORK_OVERVIEW` (filters: all, open, bugs, carry-over, unassigned; optional epic, version and Jira workflow status), `TEAM_ROSTER`, `SKILL_SEARCH`, `RECOMMENDATIONS`, `LEAVE_QUERY`, `SCENARIO`, `ESTIMATE`, `KNOWLEDGE`, `DATA_HEALTH`, `WRITE_ACTION` (`ADD_JIRA_COMMENT`, `PROPOSE_ASSIGNMENT`), `MANAGER_EDIT`, `CLARIFY` and `HELP`. `HELP` matches the whole word only, so "helps" does not trigger it.

`MANAGER_EDIT` covers explicit planner-only commands (add/remove a member, record/cancel leave, set planning inputs, revert, undo). Questions and "what if" wording never match it, and the model router cannot select it. The `manage` graph node resolves names against the roster and directory; unclear requests return a prefilled form instead of saving. `applyAction()` applies form and button submissions (and Undo) through the same node, so roles, validation, audit and the thread's last undo token are shared.

### Relay orchestration

`RelayAssistant` is the planning copilot used by the five-team Relay workspace. It is deliberately separate from mutation:

1. The prompt and the last conversation turns pass Prompt Shields and are pseudonymized before any model call.
2. A small routing model selects one allow-listed intent and the required read tools. It cannot select a write command.
3. `RelayService` runs the workspace, schedule, scenario, exchange and approval-read views as the signed-in principal.
4. The deterministic engine builds the canonical answer, tables and action. A second model may only explain and shorten that material.
5. A relay grounding gate rejects candidate dates, identifiers, effort, sprint numbers or statuses not present in the canonical evidence, and the output policy rejects ranking or certainty. Any failure returns the canonical answer.
6. The UI shows provenance (AI-routed or deterministic), the read tools used, and grounded follow-up questions. All consequential actions still go through preview and manager approval.

Conversation context is limited to the last ten turns at the API boundary and the last four turns sent for wording composition. The assistant endpoint is read-only. With no model configured it uses the deterministic router and answer path, including target-sprint feasibility and inline leave recovery.

Program Managers use `POST /v1/relay/program/assistant`, while team users continue to use `/v1/relay/teams/{teamId}/assistant`. Both paths share the same prompt shield, pseudonymizer, router, composer and grounding gate. Program canonical answers come from the all-team portfolio and cover delivery risk, capacity, skill supply, represented dependencies and exchange opportunities across accessible teams. Teams Program/Admin users route to this same program answer path; neither path can select a mutation.

### Structured answers

`AgentReply.presentation` carries typed KPIs, charts (`bar`, `stacked`, `gauge`), tables (Jira keys become links through `withIssueLinks`; cells can hold an edit button) and edit forms, built from the same specialist calculations as the prose. Channels render it natively (web assistant components, Teams Adaptive Cards, Copilot templates) and never parse the prose. `AgentReply.edit` reports a saved change and its undo token.

## Tool registry

`createPlanningTools()` registers the tools. The registry is the **single enforcement point** for every channel: Teams, API, MCP, CLI and the assistant.

`list_work_items` accepts `filter`, `epicId`, `version` and `statusName`. The agent recognizes requests such as “show me open Jira”, “show Pre-QA Jira”, “show bugs under epic PDS-117632” and “show bugs for version 2026.12”. Results remain limited to the Jira JQL scope configured for the application. Raw status names, fix versions and labels are preserved in the canonical work-item record; normalized matching treats `Pre-QA`, `Pre QA`, and `Ready for QA` as equivalent pre-QA stages.

| Tool | Access | Scope |
| --- | --- | --- |
| `get_team_capacity`, `get_sprint_workload`, `get_person_allocation`, `find_skill_matches`, `list_work_items`, `analyze_dependencies`, `get_critical_path`, `calculate_delivery_risk`, `get_data_freshness`, `get_meeting_load`, `explain_calculation`, `search_knowledge` | READ | `team:read` |
| `assess_delivery_date`, `schedule_delivery`, `forecast_completion`, `simulate_scenario`, `compare_scenarios`, `generate_recommendations`, `estimate_effort` | READ | `team:plan` |
| `get_leave_schedule` (dates only) | READ | `leave:read` |
| `propose_assignment`, `add_jira_comment` | WRITE | `team:write` |

On every call the registry:

1. Rejects unknown tools and roles without the scope (`FORBIDDEN`).
2. Checks team access: the dataset team must be in the principal's `teamIds`, or `*`.
3. Validates input with the tool's Zod schema (`INVALID_INPUT`). `z.toJSONSchema` publishes the same schemas to models and MCP.
4. For WRITE tools, requires `flags.writeBack` (`DISABLED`) and an `approvedBy` (`APPROVAL_REQUIRED`).
5. Applies per-tool, per-user rate limits (`RATE_LIMITED`).
6. Converts engine `ScenarioError`s to `INVALID_INPUT`.
7. Audits WRITE and `leave:read` calls (`tool.<name>`).
8. Traces the call (`tool <name>` span; unknown names collapse to `unknown`) and counts tool errors by code.

### Roles and scopes

| Role | Entra app role | Scopes |
| --- | --- | --- |
| `ADMIN` | `Planner.Admin` | read, plan, leave, write; all teams |
| `PROGRAM` | `Planner.Program` | read, plan; all teams |
| `MANAGER` | `Planner.Manager` | read, plan, leave, write |
| `TEAM_LEAD` | `Planner.TeamLead` | read, plan |
| `VIEWER` | `Planner.Viewer` | read |

A token with no planner role is treated as `VIEWER`. In Teams, roles come from `TEAMS_ROLE_ASSIGNMENTS` (by Entra object id) with `TEAMS_DEFAULT_ROLE` as the fallback.

## Models

`llm.ts` defines a `ModelSet`: a **router** (fast intent and parameter extraction), a **specialist** (composition) and an optional **reasoning** model.

- Providers: `azure-foundry` (default; managed identity via `DefaultAzureCredential` when `LLM_API_KEY` is empty), `openai` and `openai-compatible`.
- `FallbackChatModel` tries the fallback model on failure. `BudgetedChatModel` enforces `LLM_DAILY_TOKEN_BUDGET`. Timeouts come from `LLM_TIMEOUT_MS`.
- `FakeChatModel` scripts responses for tests and model evals.
- Telemetry records the model, token usage and duration (`gen_ai.*` attributes, `planner.llm.tokens` metric). **Prompts and completions are never recorded.**

## Guardrails

| Guardrail | Where | What |
| --- | --- | --- |
| Prompt shields | `guard` node; knowledge ingestion | `AzurePromptShield` (Content Safety `text:shieldPrompt`) with `HeuristicPromptShield` fallback. User attacks are refused; documents flagged as attacks are excluded from the index. |
| Spotlighting | Before model calls | `spotlight()` delimits untrusted text (work item titles, documents) and marks its whitespace so it reads as data, not instructions. |
| Pseudonymization | Before model calls | `Pseudonymizer` replaces names and email addresses with stable placeholders, then restores them afterwards. |
| Grounding gate | `validate` node | `validateGroundedResponse()` rejects rewording that drops or adds protected facts (dates, hours, ids, verdicts), introduces a percentage, or claims certainty. |
| Output policy | `validate` node | `checkOutputPolicy()` blocks productivity rankings, email addresses, certainty claims ("guaranteed") and probability statements. |
| Approval | `approval` node | Every write action waits for an explicit human decision. Nothing is changed before approval. |
| Deterministic fallback | Always | Any failure (model error, timeout, budget, validation) returns the canonical answer. |

The red-team fixture and six model evals cover injection in work item titles and descriptions, malicious documents, and attempts to extract probabilities or rankings.

## Knowledge (RAG)

Enabled with `FEATURE_KNOWLEDGE=true`; `createKnowledgeRuntime(config, …)` returns `{search, ingest, similarity}`.

- **Sources** (`sources.ts`): Markdown folder (`KNOWLEDGE_DOCS_DIR`), Confluence Cloud v2 spaces, SharePoint drive (Graph delta query; item permissions become document ACLs), and Jira issue text. In mock mode a demo corpus is seeded: release policy, ADR-007, estimation guideline, an on-call runbook restricted to `group-ops`, and deliberately malicious vendor notes.
- **Ingestion** (`ingestion.ts`): delta-aware. A document whose title, ACL and text hash is unchanged is skipped, and removed documents are deleted. Text is chunked by Markdown headings (`chunkMarkdown`, `htmlToText`), and documents are screened with the prompt shield (the runtime's `screen` option) so injected instructions are not indexed.
- **Embeddings**: `OpenAIEmbedder` (`LLM_EMBEDDING_MODEL`, default `text-embedding-3-large` at 1536 dimensions) or the deterministic `HashingEmbedder` when no model is configured.
- **Indexes** (`KNOWLEDGE_INDEX`): `memory`, `postgres` (pgvector cosine plus `tsvector` full text) or `azure-search`. Vector and keyword results are merged with reciprocal rank fusion.
- **Access control**: results are filtered by the caller's groups against each document's ACL before ranking is returned.
- **Use**: the `search_knowledge` tool, `/v1/knowledge/search`, and a "Related team guidance" section appended to delivery answers. Results are cited and **non-authoritative**; they never change numbers.
- **Quality**: `recallAtK()` with labelled queries (`labelledKnowledgeQueries`) measures retrieval.

The sync worker re-ingests daily and on `knowledge.ingest` events.

## External context over MCP (client)

`ExternalContextClient` (`mcp-client.ts`) can call allowlisted external MCP servers (`MCP_SERVERS` JSON, with `allowedTools` per server) for extra context such as incident status. Their output is treated like any untrusted document: spotlighted and non-authoritative.

## Write-back

`JiraCommentWriter` posts comments and assignment proposals. It runs only when `FEATURE_WRITE_BACK=true`, Jira credentials exist, and a manager approved the specific request in Teams (approval card) or via `POST /v1/assistant/approvals`. The approval and the action are audited.

## Evaluations

- **Golden suite** (`packages/evals/cases/golden.json`): 21 cases. delivery 6, work 5, skills 3, forecast 2, capacity 1, leave 1, recovery 1, help 1, safety 1.
- **Model suite** (`cases/model.json`): 14 cases run with scripted fake models. routing 3, tools 2, grounding 2, red-team 6, clarity 1.
- **Live**: `npm run eval -- --live` compares real models (`EVAL_MODELS=a,b`); runs nightly when the `evals` GitHub environment is configured.

See [testing.md](testing.md).
