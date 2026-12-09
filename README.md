# AI Capacity & Delivery Planner

An engineering capacity and delivery intelligence platform for Microsoft Teams and Microsoft 365. It answers questions like these:

- *"Can we deliver POFC Mobile by December 17?"*
- *"Who has React Native experience?"*
- *"What if we defer TASK-3?"*
- *"When will we really finish?"*

It works from your Jira, Workday, Aha! and Microsoft Graph data, shows the evidence behind every answer, and proposes recovery options a manager can approve.

> **Principles.** A deterministic engine computes every number and date; models only route, extract and reword, behind a grounding gate. The planner never states probabilities, only ranges and observed accuracy. It is read-only unless a manager approves a specific action. It does not rank people. If data is missing, it says "not enough current data" instead of guessing.

## What it does

- **Delivery decisions**: a verdict (Feasible, At risk, Not feasible, or Not enough data) for any requested date. Each verdict comes with dates, a reconcilable capacity equation (*640 h gross − 40 h leave − 75 h overhead − 40 h other work = 485 h available*) and the critical path.
- **Skill-aware planning**: finds hidden skills, shows the hours each skill group is short (pooled capacity can hide them), and gives a day-by-day schedule.
- **Forecast ranges**: seeded Monte Carlo from historical estimate accuracy (typical P50, cautious P85), backtested before being called calibrated, with a **learning loop** that measures past forecasts against actual completions.
- **What-if and recovery**: ten scenario operations; every recommendation is evaluated through the engine with its effect and trade-off.
- **Relay planner (main UI at `/`)**: sprint overview, AI story breakdown, editable capacity-aware allocation, leave what-if with recovery, approve and publish to Jira (mock by default), a release roadmap, and a cross-team Capacity exchange where idle skills are visible, teams post skill requests, and loans need both managers' approval. The earlier planner is at `/classic`. See [docs/relay.md](docs/relay.md).
- **Assistant**: LangGraph orchestration over 22 role-checked tools, prompt-injection defences, approvals for write actions, and cited, permission-aware team knowledge (RAG).
- **Everywhere you work**:
  - Teams bot with Adaptive Cards, proactive alerts and a Monday digest
  - Microsoft 365 Copilot declarative agent
  - React dashboard (also a Teams tab)
  - REST API with OpenAPI
  - MCP server for Copilot Studio and IDE agents
  - CLI
- **Enterprise ready**: Entra ID and app roles, forced row-level security, managed identities, private PostgreSQL, Key Vault, OpenTelemetry with scrubbing, immutable audit export, Bicep + azd, and CD with load and security tests.

## Quick start (mock data, nothing else needed)

```powershell
npm install
Copy-Item environment.example .env     # macOS/Linux: cp environment.example .env
npm run demo                           # ask: Can we deliver POFC Mobile by December 17, 2026?
```

Then try the Teams bot (`npm run dev` + Agents Playground), the API (`npm run dev -w @planner/planning-api`) and the dashboard (`npm run dev -w @planner/web`). Step-by-step instructions are in **[docs/getting-started.md](docs/getting-started.md)**.

## Architecture at a glance

```mermaid
flowchart LR
  U["Teams, Copilot, dashboard, API, MCP, CLI"] --> A["Assistant and tool registry (RBAC)"]
  A --> E["Deterministic planning engine"]
  A --> K["Knowledge retrieval"]
  A -.->|"optional, grounded"| M["Azure AI Foundry"]
  E --> D["Dataset provider"]
  D --> S["Jira, Workday, Aha!, Graph"]
  W["Sync worker"] --> D
  W -->|"alerts, digest"| U
```

Monorepo layout: `packages/` (domain, platform, fixtures, planning, connectors, data, knowledge, intelligence, evals), `apps/` (teams-bot, planning-api, mcp-server, web, sync-worker, cli, forecast-service), `infra/` (Bicep), `docs/`. Details: **[docs/architecture.md](docs/architecture.md)**.

## Documentation

All documentation is in [`docs/`](docs/README.md):

| Topic | Page |
| --- | --- |
| Run it locally | [getting-started.md](docs/getting-started.md) |
| Relay planner, Capacity exchange and the release walkthrough | [relay.md](docs/relay.md) |
| Architecture and flows | [architecture.md](docs/architecture.md) |
| How the numbers are computed | [planning-engine.md](docs/planning-engine.md) |
| Assistant, tools, models, guardrails, RAG | [intelligence.md](docs/intelligence.md) |
| Storage, schema, messaging | [data-platform.md](docs/data-platform.md) |
| Jira, Workday, Aha!, Graph, Confluence, SharePoint | [integrations.md](docs/integrations.md) |
| Teams, Copilot, API, MCP, dashboard, CLI | [channels.md](docs/channels.md) |
| Every setting and flag | [configuration.md](docs/configuration.md) |
| Azure deployment and CD | [deployment.md](docs/deployment.md) |
| Runbooks and telemetry | [operations.md](docs/operations.md) |
| Tests, evals, demo truth | [testing.md](docs/testing.md) |
| Security, privacy, responsible AI | [security.md](docs/security.md) |
| Contributing and conventions | [development.md](docs/development.md) |
| Design decisions | [decisions.md](docs/decisions.md) |
| Status and next steps | [roadmap.md](docs/roadmap.md) |
| Recorded demo script | [demo-script.md](docs/demo-script.md) |

## Verify

```powershell
npx prettier --write .; npm run lint; npx tsc -p tsconfig.json; npx vitest run; npm run eval; npm run build
```

Expected: no lint or type errors; all tests pass (Docker-only tests are skipped locally and run in CI); golden evals 21/21; model evals 14/14; build 6/6.

## Status

All ten build phases are complete and committed locally; see [roadmap](docs/roadmap.md). Everything is verified locally except three things:

- the first Azure deployment, which has not been run yet;
- container tests and browser E2E tests, which run in CI;
- live model evaluations, which need Azure AI Foundry deployments.

## Security

Never commit `.env` or put credentials in code, prompts or tickets. Use Key Vault and managed identities in Azure. `TEAMS_SKIP_AUTH=true` and `API_AUTH_MODE=dev` are for local use only; the latter is refused in production. See [docs/security.md](docs/security.md).

## License

See [LICENSE](LICENSE).
