# Architecture

The AI Capacity & Delivery Planner helps engineering managers decide whether a team can deliver work by a date, why not, and what would fix it. It combines work (Jira, Aha!), people and availability (Workday, Microsoft Graph) and team knowledge (Confluence, SharePoint, repository docs). Answers come through Microsoft Teams, Microsoft 365 Copilot, a web dashboard, a REST API, an MCP server and a CLI.

## Principles (non-negotiable)

1. **The deterministic engine owns every number and date.** Capacity, schedules, forecasts, risks and verdicts come from tested TypeScript code. Models only route ambiguous questions, extract what-if operations and reword answers; a grounding gate rejects any rewording that changes protected facts.
2. **No probabilities.** Forecasts are ranges (typical P50 and cautious P85) labelled *uncalibrated* until backtests pass. The 0–100 planning risk index is explicitly *not a probability*. Calibration reports show observed past frequencies only.
3. **Read-only by default.** Write actions (Jira comments, assignment proposals) need `FEATURE_WRITE_BACK=true` **and** a human approval for each action.
4. **Privacy by design.** Meeting load is team-level only, leave is dates-only for authorized roles, and the planner never ranks individual productivity. Names and emails are pseudonymized before text reaches a model, and telemetry is scrubbed.
5. **Say "not enough data" instead of guessing.** Missing dependency forecasts, stale sources or unsupported date granularity produce `NOT_ENOUGH_DATA` with the reason.

## System context

```mermaid
flowchart LR
  subgraph People
    MGR["Managers and team leads"]
    PRG["Program managers and admins"]
  end
  subgraph Channels
    TB["Teams bot"]
    CP["Microsoft 365 Copilot agent"]
    WB["Web dashboard and Teams tab"]
    API["Planning API"]
    MCP["MCP server"]
    CLI["CLI"]
  end
  subgraph Core["Planner core"]
    AS["Assistant: LangGraph orchestrator and tool registry"]
    EN["Deterministic planning engine"]
    KN["Knowledge retrieval"]
    DP["Dataset provider (connectors)"]
  end
  subgraph Sources["Enterprise sources, read-only"]
    JI["Jira"]
    WD["Workday"]
    AH["Aha!"]
    GR["Microsoft Graph"]
    DOC["Confluence, SharePoint, Markdown"]
  end
  AI["Azure AI Foundry models and Content Safety"]
  MGR --> TB & CP & WB
  PRG --> WB & API & MCP
  TB & CP & WB & API & MCP & CLI --> AS
  AS --> EN
  AS --> KN
  AS -.->|"optional"| AI
  EN --> DP
  DP --> JI & WD & AH & GR
  KN --> DOC
```

## Runtime components

| Component | Package | Port | Purpose |
| --- | --- | --- | --- |
| Teams bot | `apps/teams-bot` | 3978 | Chat with Adaptive Cards, approvals, feedback, proactive alerts and weekly digest. Teams app package and Copilot declarative agent in `appPackage/`. |
| Planning API | `apps/planning-api` | 8090 | REST/OpenAPI over the tool registry and assistant; Entra ID auth, ETags, idempotency, exports. Also hosts `migrate.js`. |
| MCP server | `apps/mcp-server` | 8091 (`/mcp`) | Read-only planner tools, resources and prompts over stdio or Streamable HTTP (Copilot Studio, IDE agents). |
| Planner UI | `apps/web` | 5173 dev, 8080 container | React 19 + Fluent UI SPA served by nginx, which proxies `/v1` to the API. The same experience runs in the browser and the Teams personal tab/task module. It includes team setup and sprint estimation. |
| Sync worker | `apps/sync-worker` | 8081 | Reconciles sources, stores snapshots, recomputes plans, records predictions and outcomes, evaluates alerts, sends the digest, exports audit, ingests knowledge, receives Jira webhooks. Runs as a single replica. |
| Forecast service | `apps/forecast-service` (Python) | 8080 internal | Optional effort-quantile service (FastAPI); the TypeScript fallback is always available. |
| Migration job | planning-api image | – | Applies SQL migrations and grants database roles before each rollout. |
| CLI | `apps/cli` | – | Local demo, one-shot questions, direct read-only tool calls, integration checks. |

```mermaid
flowchart TB
  subgraph Edge
    WEB["web: nginx and SPA, 8080"]
    APIM["API Management, optional"]
  end
  subgraph Apps["Container Apps environment in a VNet"]
    API["planning-api, 8090"]
    MCPS["mcp-server, 8091 /mcp"]
    BOT["teams-bot, 3978"]
    WRK["sync-worker, 8081, single replica"]
    FC["forecast-service, internal"]
    JOB["migration job"]
  end
  subgraph Data
    PG[("PostgreSQL 16 and pgvector, private")]
    RD[("Redis")]
    SB[["Service Bus topic planner-events"]]
    ST[("Blob: plan-snapshots, audit-export")]
    KV["Key Vault"]
  end
  WEB -->|"/v1 proxy"| API
  APIM --> API
  API --> PG & RD & ST
  MCPS --> PG
  BOT --> PG & RD
  WRK --> PG & RD & ST
  WRK -->|"outbox dispatch"| SB
  SB -->|"worker subscriptions"| WRK
  SB -->|"teams-delivery"| BOT
  API & WRK -.-> FC
  JOB --> PG
  KV -.->|"secrets via managed identity"| API & BOT & WRK & MCPS
```

## Packages (monorepo)

npm workspaces plus Turborepo. Packages are *source-first* (`exports` points at `src/index.ts`) and are bundled into each app with esbuild (`scripts/build-app.mjs`). Third-party modules stay external.

| Package | Responsibility |
| --- | --- |
| `@planner/domain` | Zod canonical model (`schemas.ts`), derived types (`types.ts`), assessment and validation contracts (`assessment.ts`). |
| `@planner/platform` | Configuration (`loadConfig`, validated with Zod), `.env` loading, feature flags, telemetry helpers (`traced`, `countEvent`, `log`, scrubbing) and the OpenTelemetry preload (`instrumentation.ts`). |
| `@planner/fixtures` | Mock datasets (baseline, enriched, not-feasible, degraded, red-team) and the demo knowledge corpus. |
| `@planner/planning` | Deterministic engine: calendar, capacity, skills, allocation, scheduler, forecast, estimation, scenarios, risks, recommendations, planner, dataset and response validation, calibration. |
| `@planner/connectors` | Resilient HTTP client; Jira, Workday, Aha!, Graph and forecast-service clients; the enterprise dataset provider and mock provider. |
| `@planner/data` | Ports and adapters: memory, PostgreSQL, Redis, Service Bus, Blob; migrations; manager leave/membership/planning override stores; dataset overlay providers; outbox, snapshots, audit export and learning store. |
| `@planner/knowledge` | Chunking, embeddings, vector and full-text indexes (memory, PostgreSQL, Azure AI Search), sources, ingestion, hybrid search. |
| `@planner/intelligence` | Intents, tool registry and RBAC, specialists, LangGraph assistant, models, guardrails, grounding gate, Entra auth, MCP client. |
| `@planner/evals` | Golden and model evaluation suites and the runner (`npm run eval`). |

```mermaid
flowchart BT
  domain["domain"]
  platform["platform"]
  fixtures["fixtures"]
  planning["planning"]
  connectors["connectors"]
  data["data"]
  knowledge["knowledge"]
  intelligence["intelligence"]
  evals["evals"]
  apps["apps"]
  planning --> domain
  fixtures --> domain
  connectors --> planning & platform & fixtures
  data --> connectors & planning & platform
  knowledge --> connectors & data & platform
  intelligence --> knowledge & data & connectors
  evals --> intelligence & fixtures
  apps --> intelligence & data
```

Arrows mean "depends on". The engine (`planning`) has no I/O and no dependency on models, storage or channels.

## Key flows

### An assistant question

```mermaid
sequenceDiagram
  actor U as Manager
  participant C as Teams bot or API
  participant G as Planner graph
  participant R as Tool registry
  participant E as Planning engine
  participant M as Models, optional
  U->>C: Can we deliver POFC Mobile by Dec 17?
  C->>G: respondDetailed(message, principal, threadId)
  G->>G: guard: prompt shield on user input
  G->>G: route: rules, follow-up memory, model only if ambiguous
  G->>R: invoke tools with principal (RBAC, team, schema, rate limit)
  R->>E: buildDeliveryPlan, validateDeliveryAssessment
  E-->>R: verdict, dates, hours, evidence
  G->>G: approval: interrupt for write tools
  G->>M: optional rewording (pseudonymized, spotlighted)
  G->>G: validate: grounding gate and output policy, else canonical text
  G-->>C: text, verdict, issues, pending approval
  C-->>U: Adaptive Card or JSON
```

### Data sync, learning and proactive delivery

```mermaid
sequenceDiagram
  participant S as Timer or Jira webhook
  participant W as sync-worker
  participant O as Outbox in PostgreSQL
  participant B as Service Bus
  participant T as Teams bot
  S->>W: reconcile, or webhook to source.changed
  W->>W: fetch sources, hash dataset
  W->>O: new dataset, so snapshot.recompute
  O->>B: dispatch every 5 s
  B->>W: snapshot-recompute
  W->>W: plan and forecast, record prediction and any completion
  W->>O: alerts.evaluate
  B->>W: alerts-evaluate
  W->>O: alerts.deliver for new HIGH risks, once a week each
  B->>T: teams-delivery
  T->>T: post cards to known conversations
```

The worker also sends `digest.deliver` every Monday from 08:00 UTC, exports the previous day's audit events, and re-ingests knowledge daily.

### A dashboard or API call

The browser gets an Entra ID token: MSAL in the browser, or Teams SSO in the tab. It calls `/v1/...` on the dashboard origin, and nginx proxies to the planning API. The API validates the JWT, maps app roles to planner roles, checks team access and the per-caller rate limit, then calls the same tool registry the assistant uses. Responses carry weak ETags; mutating calls accept `Idempotency-Key`.

## Cross-cutting concerns

- **Identity and access.** Entra ID app roles `Planner.Admin/Program/Manager/TeamLead/Viewer` map to roles. Roles map to scopes (`team:read`, `team:plan`, `leave:read`, `team:write`), enforced in the tool registry for every channel. Team isolation is enforced twice: by the principal's team list and by PostgreSQL row-level security. See [security.md](security.md).
- **One team per deployment today.** `PLANNING_TEAM_ID` and `PLANNING_EPIC_ID` select the team and epic. Schema, RLS and principals are multi-team ready; see [roadmap.md](roadmap.md).
- **Configuration.** All settings are validated once at startup (`loadConfig`); invalid combinations fail fast with a list of issues. See [configuration.md](configuration.md).
- **Observability.** OpenTelemetry via the Azure Monitor distro, plus manual spans for tools, model calls, connector calls, assistant turns and worker jobs, with secrets and personal data scrubbed. See [operations.md](operations.md).
- **Reliability.** Outbox plus at-least-once delivery with idempotent consumers. A failed attempt releases its claim so redelivery works, and dead-lettering follows the max delivery count. Connectors use timeouts, bounded retries and circuit breakers, and failing sources degrade to `sourceHealth` instead of failing the plan.

## Repository map

```text
apps/            cli, teams-bot (+ appPackage), planning-api, mcp-server, web, sync-worker, forecast-service (Python)
packages/        domain, platform, fixtures, planning, connectors, data (+ migrations), knowledge, intelligence, evals
infra/           Bicep (main, resources, app, postgres-admin), APIM policy, azd parameters, scripts, Service Bus emulator config
tests/load/      k6 load test
docs/            this documentation
.github/         CI, CD (reusable deploy), nightly evals, CodeQL, dependency review
.zap/            OWASP ZAP baseline rules
Dockerfile       Node app image (APP build arg), telemetry preload, migrations copied to /srv/migrations
docker-compose.yml  local infra (PostgreSQL, Redis, Azurite, Service Bus emulator) and app containers (profile "apps")
azure.yaml       azd services and post-deploy migration hook
```
