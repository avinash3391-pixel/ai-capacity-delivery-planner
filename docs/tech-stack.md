# Technology stack

## Repository and runtime

| Area | Technology | Use |
| --- | --- | --- |
| Workspace | npm workspaces, Turborepo | Monorepo orchestration and cached builds |
| Language | TypeScript 5.9.3, ESM, Node.js 20+ | Planner engine, APIs, Teams bot, web client, worker and shared packages |
| Validation | Zod | Config, HTTP payloads, canonical domain schemas and API/tool inputs |
| Build | esbuild, Vite 8, TypeScript | Service bundles and production web build |
| Quality | ESLint 10, Prettier 3, Vitest 2.x | Lint, format and unit/component/integration tests |

## User experience

| Area | Technology | Use |
| --- | --- | --- |
| Planner UI | React 19, React Router 7, Fluent UI v9 | Teams-hosted personal tab and browser planner |
| State and data | TanStack Query 5, Zustand 5 | Server state, mutations, UI density/theme/navigation state |
| Graphs | React Flow 13 | Dependency and critical-path visualization |
| Auth | Microsoft Teams JS 2.x, MSAL Browser 5.x | Teams SSO and browser Entra sign-in |
| Teams | Microsoft Teams Apps SDK 2.x, Adaptive Cards 1.5 | Bot, actions, chat cards, approvals and proactive messages |
| Testing | Testing Library, jsdom, axe-core, Playwright | Accessible UI tests and browser workflows |

The web planner is the shared rich experience. Teams chat shows compact KPIs and tables, while the Teams tab/task-module link opens the same React pages for charts, detailed tables and editing. There is no separate dashboard data model.

## Services and planning

| Area | Technology | Use |
| --- | --- | --- |
| REST API | Fastify 5 | Team-scoped API, OpenAPI 3.1, auth, ETags and idempotency |
| Agent | LangGraph JS | Intent routing, specialist/tool execution, conversation state and approvals |
| Tools | Tool registry shared by API, assistant and MCP | RBAC and deterministic planning actions |
| MCP | Model Context Protocol TypeScript SDK | Read-only tool access for Copilot Studio, IDE agents and external MCP clients |
| Forecasting | Deterministic TypeScript engine, optional FastAPI Python 3.11+ | Similar-work effort ranges, schedule simulation and optional external quantiles |
| Scheduling | Min-cost max-flow allocation plus day-by-day scheduler | Skill-aware staffing and completion dates |

## Data and integrations

| Area | Technology | Use |
| --- | --- | --- |
| Operational store | PostgreSQL 16 with pgvector | Snapshots, overrides, audit, learning, knowledge and outbox |
| Isolation | PostgreSQL forced RLS and `app.team_id` | Team boundary for every persisted table |
| Cache/rate/idempotency | Redis 6 client API | Response state, rate limits and durable request claims |
| Messaging | Azure Service Bus | Outbox-backed planning events and proactive Teams delivery |
| Files | Azure Blob Storage / Azurite | Plan snapshots and append-only audit exports |
| Search | PostgreSQL vector + full-text; optional Azure AI Search | Knowledge retrieval and similar-work evidence |
| Enterprise sources | Jira, Workday, Aha!, Microsoft Graph | Work, people, availability, portfolio, meetings and completed history |
| Secrets and identity | Entra ID, Azure managed identity, Key Vault | Workload and source authentication |

## Manager-owned planning data

Manager leave, membership and planning settings are stored separately from source-system data and overlaid on the connector dataset before any planner calculation. The overlay chain is shared by the planning API, Teams bot, sync worker and MCP server.

- `manager_leave_overrides` stores manager-reported dated leave and reconciliation state.
- `manager_membership_overrides` stores planner-only `INCLUDE`/`EXCLUDE` decisions, including cross-team additions.
- `manager_planning_settings` stores editable planning dates, sprint, target and working-pattern values.
- `audit_events` records every manager change.

## Deployment and operations

| Area | Technology | Use |
| --- | --- | --- |
| Containers | Docker, nginx | Web delivery and service images |
| Azure compute | Azure Container Apps, Container Apps Jobs | API, bot, worker, MCP and migration job |
| Infrastructure | Bicep | Azure resources and managed identities |
| API edge | Azure API Management (optional) | Gateway and policy enforcement |
| Telemetry | OpenTelemetry, Application Insights | Traces, metrics, logs and correlation |
| CI/CD | GitHub Actions | Build, test, migration and staged deployment |

See [architecture.md](architecture.md) for component relationships, [data-platform.md](data-platform.md) for persistence, and [development.md](development.md) for local versions and commands.
