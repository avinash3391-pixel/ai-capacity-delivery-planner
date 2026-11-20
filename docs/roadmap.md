# Roadmap and status

## Delivered (commits on `main`, local, not pushed)

| Phase | Commit | Scope |
| --- | --- | --- |
| 0 Engineering foundation | `a7833ec` | Monorepo, TypeScript, lint and format, CI, configuration and flags |
| 1 Canonical model and planning | `cef1dda` | Zod model; calendar capacity, skill-aware allocation, scheduler, scenarios, risks, recommendations, validator |
| 2 Forecasting | `62a04a7` | Seeded Monte Carlo, backtests, effort estimation, Python forecast service with fallback |
| 3 Data platform | `108f3d4` | Ports and adapters; PostgreSQL (RLS, pgvector), Redis, Service Bus, Blob; outbox; snapshots; Testcontainers |
| 4 Integrations | `48d2e95` | Resilient HTTP; Jira (blockers, changelog, sprints, history, webhooks), Workday (calendar mode, absences, crosswalk), Aha! v3/v1, Graph meeting load; sync worker |
| 5 Multi-agent intelligence | `6b1cd0d` | LangGraph assistant, 22 tools with RBAC, models with fallback and budget, guardrails, approvals, model evals, red-team fixture |
| 6 Knowledge (RAG) | `907604b` | Sources (Markdown, Confluence, SharePoint, Jira), delta ingestion, hybrid search, ACLs, recall evaluation |
| 7 Experiences and exposure | `8e21399` | Planning API (Entra, ETags, idempotency, OpenAPI, CSV and PowerPoint), MCP server, Teams cards and app package, Microsoft 365 Copilot agent, React dashboard, CLI tool mode |
| 8 Azure platform and operations | `9935345` | Bicep + azd, private Entra-only PostgreSQL, managed identities, APIM, Bot with managed identity, OpenTelemetry, migration job, CD (dev → test → prod) with k6 and ZAP, bus routing and redelivery fixes |
| 9 Learning loop and proactive copilot | `efbd54a` | Predictions and outcomes, calibration report, feedback analytics, proactive alerts with weekly de-duplication, Monday digest, nightly evals, dashboard forecast accuracy |
| Docs consolidation | (this change) | `docs/` folder; `FEATURE_PROACTIVE_ALERTS` wired; editor pinned to workspace TypeScript |

## Verification status

| Area | Status |
| --- | --- |
| Lint, types, unit and integration tests (non-Docker), evals, builds | **Verified locally** at every commit |
| TypeScript 6.0.3 compatibility | Verified (`npx -p typescript@6.0.3 tsc`) |
| Bicep compile and lint | Verified locally (Bicep 0.49.2) and in CI |
| Testcontainers tests (PostgreSQL, Redis) | **CI only** (no Docker on the dev machine) |
| Playwright E2E | **CI only** |
| Container images | **CI only** |
| Azure deployment (`azd up`, CD) | **Not yet run against a subscription.** Expect first-run fixes: regional model availability and quota, API versions, Container Apps placeholder behaviour, Bot and Teams channel setup |
| Live model evals | Not yet run (needs Azure AI Foundry deployments) |
| Real Jira, Workday, Aha! and Graph | Contract-tested with fakes; needs tenant credentials for end-to-end runs |

## Known gaps and next steps

1. **First Azure deployment**: run `azd up` in a dev subscription, fix what fails, then set up the GitHub environments and run CD end to end.
2. **Private networking for the remaining services**: private endpoints for Key Vault, Storage, Service Bus (Premium), Redis and AI services; restrict API ingress to APIM and the dashboard.
3. **Redis with Entra auth** to remove the last key (ADR-012).
4. **Multi-team deployments**: the schema, RLS and principals are multi-team ready, but each deployment plans one `PLANNING_TEAM_ID`/`PLANNING_EPIC_ID`. Next: a team registry, per-team sync, and choosing the team per request in the bot, dashboard and API.
5. **Reserved tables**: `plan_snapshots`, `scenarios`, `recommendations`, `recommendation_outcomes`, `conversations`, `conversation_turns`, `feedback` and `eval_runs` exist but are unused. Either implement recommendation decision tracking (accept or dismiss in the dashboard and Teams, then measure outcomes) and persist eval runs, or drop them in a migration.
6. **Data retention**: lifecycle rules for plan snapshots and checkpoint pruning.
7. **Calibration needs history**: reports stay `INSUFFICIENT_HISTORY` until 10 completed forecasts exist. Review bias quarterly once data accumulates.
8. **Copilot plugin auth**: register `OAuthPluginVault` in the Teams developer portal; publish the app to the org catalog.
9. **Accessibility**: manual screen-reader review beyond automated axe checks.
10. **Housekeeping**: `.env.example` is now only a pointer to `environment.example`; delete it once nothing references it. Archive `.github/modernize/assessment/…/architecture-diagram.md`, which describes the pre-monorepo app.
