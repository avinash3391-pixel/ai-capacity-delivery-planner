# Architecture decision log

Short records of the decisions that shape the system. Each one states the decision, why it was made, and what it costs. Add new entries at the end; don't rewrite history. Supersede an entry with a new one instead.

### ADR-001 The deterministic engine owns every number

**Decision:** capacity, dates, forecasts, risks and verdicts come only from `@planner/planning`. Models may route, extract what-if operations and reword; a grounding gate rejects any rewording that changes protected facts, falling back to the canonical text.
**Why:** managers commit dates on these numbers; they must be reproducible, testable and explainable.
**Cost:** less fluent answers without a model, and every new numeric capability needs engine code.

### ADR-002 No probabilities

**Decision:** show ranges (typical P50, cautious P85) labelled *uncalibrated* until backtests pass. The 0–100 risk index is "not a probability", and calibration reports observed frequencies. The output policy blocks "% chance", "guaranteed" and similar phrases.
**Why:** small, noisy histories make probability claims misleading, and stakeholders over-trust them.
**Cost:** some users ask for "the probability"; the answer explains why it is a range.

### ADR-003 Read-only by default; human approval for every write

**Decision:** write tools need `FEATURE_WRITE_BACK=true` **and** an approval for the exact request (LangGraph interrupt). They are never exposed over MCP or CLI tool mode.
**Why:** planning advice must not silently change systems of record.
**Cost:** an extra click for managers.

### ADR-004 Privacy-preserving people data

**Decision:** meeting load is one team-level average; leave is dates-only behind `leave:read`; there are no productivity rankings; names and emails are pseudonymized before model calls; prompts are not logged.
**Why:** works-council and privacy expectations; the planner is a planning aid, not a monitoring tool.
**Cost:** no per-person meeting insights.

### ADR-005 Monorepo with source-first packages

**Decision:** npm workspaces + Turborepo. Packages export TypeScript sources; apps are bundled with esbuild, with third-party modules external. One TypeScript version (5.9.3) for everything.
**Why:** a single change can span engine, tools and channels; no package build step to drift.
**Cost:** apps must be bundled for production; the editor and compiler must use the same TypeScript.

### ADR-006 Zod canonical model

**Decision:** one Zod schema set defines the canonical planning dataset; types are inferred and every boundary validates.
**Why:** many sources and channels; one definition of truth.

### ADR-007 LangGraph orchestration with tools

**Decision:** guard → route → act → approval → compose → validate, with a checkpointer (memory or PostgreSQL), interrupts for approvals, and a tool registry shared by all channels.
**Why:** explicit, testable control flow; durable conversations; approval as a first-class pause.
**Cost:** framework dependency; per-turn state must be reset explicitly (nulls).

### ADR-008 Ports and adapters for data; memory mode

**Decision:** every storage and messaging concern is a port with memory and Azure adapters, replaced independently.
**Why:** the full product runs on a laptop and in tests without infrastructure; production swaps adapters by configuration.

### ADR-009 Outbox, one topic and idempotent consumers

**Decision:** events go through an outbox to one Service Bus topic (`planner-events`) with the event name as the subject. Subscriptions filter by subject, in Azure SQL filters and on the client. Consumers claim message ids and **release the claim on failure**.
**Why:** at-least-once delivery without duplicates or lost retries; one routing table (`plannerSubscriptions`).
**History:** before Phase 8, every subscription received every event, so each event was processed three times; and the claim was not released on failure, so a failed message was skipped forever. Both are fixed and covered by tests.

### ADR-010 PostgreSQL + pgvector for knowledge; AI Search optional

**Decision:** hybrid search (vector + full text, reciprocal rank fusion) in PostgreSQL by default; Azure AI Search when scale requires it.
**Why:** one database to operate; ACL filtering next to the data.

### ADR-011 Forced row-level security per team

**Decision:** every team table uses `FORCE ROW LEVEL SECURITY` keyed by `app.team_id`, set per transaction by `withTeam`.
**Why:** defence in depth beyond application checks; it also protects against owner-role queries.

### ADR-012 Identity-first Azure security

**Decision:** one user-assigned managed identity per workload with least-privilege roles. PostgreSQL is Entra-only and private. Service Bus, Storage, AI and App Insights have local or key auth disabled. Remaining secrets are in Key Vault. The Teams bot uses a managed identity (no secret).
**Exception:** the Redis access key, which lives in Key Vault. Redis Entra auth is on the roadmap.

### ADR-013 Container Apps + azd + Bicep; APIM for external consumers

**Decision:** Container Apps (VNet, workload profiles), azd for developer and CD flows, Bicep validated in CI, optional APIM (BasicV2) with JWT validation and per-subject quotas. The dashboard talks to the API through its own nginx proxy (same origin).
**Why:** low operational overhead; one deployment path for laptops and pipelines; no CORS for the dashboard.

### ADR-014 Migrations run before rollout, in a job

**Decision:** CD builds the new planning-api image, runs the migration job with it, then deploys the apps. Migrations must be backward compatible (expand, then contract). The job also grants database roles to app identities.
**Why:** schema changes land before code that needs them; app identities never own the schema.

### ADR-015 App settings as base64 JSON

**Decision:** azd receives `PLANNER_APP_SETTINGS_B64` and `PLANNER_SECRET_SETTINGS_B64`.
**Why:** azd's parameter substitution cannot safely embed raw JSON; base64 survives it. Secrets go to Key Vault.

### ADR-016 OpenTelemetry via the Azure Monitor distro plus manual spans

**Decision:** an `--import` preload starts the distro (ESM hooks first). Business operations get manual spans and metrics, using only the OTel API. A span processor and the logger scrub secrets, emails and query strings.
**Why:** auto-instrumentation alone misses business meaning; mixing instrumentation package versions with the distro is fragile.

### ADR-017 Proactive delivery through the bot

**Decision:** the sync worker publishes `alerts.deliver` and `digest.deliver`. The Teams bot, which owns the Bot identity and conversation references, consumes `teams-delivery` and posts cards. Each alert is sent at most once a week; the digest once per ISO week (Monday 08:00 UTC). Everything is behind `FEATURE_PROACTIVE_ALERTS`.
**Why:** the worker needs no Teams credentials; repetition is controlled.

### ADR-018 Learning loop from observed outcomes

**Decision:** record one prediction per dataset and engine version, plus the first observed completion. An epic counts as complete only with explicit links, all done, and healthy sources. Report calibration as observed frequencies with a minimum of 10 checked forecasts.
**Why:** measure forecast quality honestly before claiming it; never learn from missing data.

### ADR-019 Dashboard tests against the real API

**Decision:** jsdom tests render the SPA against the real planning API in-process (Fastify `inject`), with axe accessibility checks. Playwright E2E tests run in CI.
**Why:** response shapes cannot drift between API and UI; accessibility regressions fail the build.
