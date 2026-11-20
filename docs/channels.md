# Channels

Every channel calls the same tool registry with the caller's principal, so RBAC, team isolation, validation, rate limits and audit behave identically everywhere.

## Microsoft Teams bot (`apps/teams-bot`)

Built on `@microsoft/teams.apps` 2.x. It listens on `PORT` (3978) and handles `/api/messages`; `GET /` is a health check.

- **Messages**: each message goes to `CapacityPlannerAgent.respondDetailed()` with the Teams conversation id as the thread id. Replies are Adaptive Cards (`cards.ts`):
  - `answerCard`: decision headline coloured by verdict, the reason, evidence behind a **Why?** toggle, follow-up actions, feedback buttons.
  - `approvalCard`: what will change, with **Approve** and **Reject** (verb `approval`).
  - `alertCard`: proactive high-severity risks, **Show recovery plan**, **Open dashboard**.
  - `digestCard`: the weekly digest (dates, risk index "not a probability", top risks, suggested actions, forecast accuracy, feedback counts).
- **Card actions** (`card.action`): `approval` resolves the pending write; `feedback` audits a rating (±1) with the intent; `ask` runs a follow-up question.
- **Identity**: `principalForTeamsUser()` maps the Entra object id to roles from `TEAMS_ROLE_ASSIGNMENTS` (JSON keyed by object id) or `TEAMS_DEFAULT_ROLE` (default `TEAM_LEAD`). `ADMIN` and `PROGRAM` see all teams. Users without an object id are `VIEWER`.
- **Proactive delivery**: the bot remembers conversation ids (cache key `teams:conversations:<team>`, last 200). It consumes the `teams-delivery` subscription and posts alert and digest cards with `app.send(conversationId, …)`. A failing conversation is logged and skipped. Delivery needs `FEATURE_PROACTIVE_ALERTS=true`.
- **Local testing**: `TEAMS_SKIP_AUTH=true` plus Microsoft 365 Agents Playground; see [getting-started.md](getting-started.md). Never use `TEAMS_SKIP_AUTH` outside local testing.
- **Authentication in Azure**: the Azure Bot uses the bot's **user-assigned managed identity** (`CLIENT_ID`, `TENANT_ID`, `MANAGED_IDENTITY_CLIENT_ID`). There is no client secret.

### Teams app package (`apps/teams-bot/appPackage`)

| File | Content |
| --- | --- |
| `manifest.json` | Manifest v1.19: bot, personal **dashboard tab** (`${{DASHBOARD_URL}}/?inTeams=true`), `webApplicationInfo` for tab SSO (`api://${{DASHBOARD_DOMAIN}}/${{AAD_APP_CLIENT_ID}}`), `copilotAgents` |
| `declarativeAgent.json` | Microsoft 365 Copilot declarative agent (schema v1.2), with instructions and conversation starters |
| `ai-plugin.json` | API plugin (v2.2, `OAuthPluginVault`) exposing six planner functions |
| `openapi.json` | OpenAPI 3.0.3 description used by the plugin |
| `color.png`, `outline.png` | Icons |

Fill the placeholders: bot id = the `BOT_ID` deployment output; `AAD_APP_CLIENT_ID` = the API app registration; `DASHBOARD_URL`/`DASHBOARD_DOMAIN` = the web app. Then zip the folder and upload it, or publish to the org catalog. The Copilot plugin needs an OAuth registration in the Teams developer portal pointing at the API app registration.

## Planning API (`apps/planning-api`)

Fastify 5 on `API_PORT` (8090). OpenAPI 3.1 is served at `/openapi.json`; `npm run openapi -w @planner/planning-api` writes `openapi.json`, and `--openapi-3.0` produces 3.0 for tools that need it.

### Authentication

- `API_AUTH_MODE=entra` validates Entra ID access tokens: signature via JWKS, issuer (v1 or v2 for `ENTRA_TENANT_ID`), audience (`ENTRA_API_AUDIENCE` or `api://<audience>`) and expiry. App roles map to planner roles.
- `API_AUTH_MODE=dev` (local only, refused when `NODE_ENV=production`) reads `x-dev-user` and `x-dev-roles` (default `dev-user`, `MANAGER`).
- Errors: 401 with `WWW-Authenticate: Bearer`; 403 for missing scope or team.

### Conventions

- **Team routes** (`/v1/teams/{teamId}/…`) check that the caller may see the team.
- **ETags**: GET responses carry weak ETags, and `If-None-Match` returns 304.
- **Idempotency**: `POST` routes marked idempotent accept `Idempotency-Key`. A replay returns the stored response with the `idempotent-replayed` header.
- **Pagination**: opaque `cursor` plus `limit`; responses include `nextCursor`.
- **Rate limit**: `API_RATE_LIMIT_PER_MINUTE` per caller (default 120), giving 429 when exceeded. Some tools also have their own per-tool limits.
- **Errors**: tool errors map to `NOT_FOUND` 404, `INVALID_INPUT` 400, `FORBIDDEN` 403, `RATE_LIMITED` 429, `DISABLED` 409 and `APPROVAL_REQUIRED` 409.
- **Security headers**: `nosniff`, `no-store`, `no-referrer`; CORS only for `API_ALLOWED_ORIGINS`; body limit 256 KB.

### Routes

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/health` | No auth |
| GET | `/openapi.json` | No auth |
| GET | `/v1/me` | Principal and roles |
| GET | `/v1/tools` | Tools the caller may use, with JSON schemas |
| POST | `/v1/tools/{name}` | Invoke a tool: `{ "input": { … } }`; idempotent |
| GET | `/v1/teams/{teamId}/capacity` | Capacity, equation, skill coverage |
| GET | `/v1/teams/{teamId}/assessment?targetDate&kind` | Validated assessment (`TARGET_DATE` or `DELIVERY_FORECAST`) |
| GET | `/v1/teams/{teamId}/schedule?targetDate` | Day-by-day schedule and critical path |
| GET | `/v1/teams/{teamId}/forecast` | Monte Carlo range |
| GET | `/v1/teams/{teamId}/risks?targetDate` | Risks and risk index |
| GET | `/v1/teams/{teamId}/recommendations?targetDate` | Options and recovery plan |
| GET | `/v1/teams/{teamId}/skills?skill=` | Ranked people with reasons |
| GET | `/v1/teams/{teamId}/dependencies` | Dependencies and affected work |
| GET | `/v1/teams/{teamId}/work-items?filter&limit&cursor` | `ALL`, `BUGS`, `CARRY_OVER` or `UNASSIGNED` |
| POST | `/v1/teams/{teamId}/scenarios` | `{ operations: [...], targetDate? }`; idempotent |
| GET | `/v1/teams/{teamId}/data-health` | As-of date, refresh times, source health |
| GET | `/v1/teams/{teamId}/calibration` | Forecast accuracy report and recent predictions |
| GET | `/v1/teams/{teamId}/feedback?days=30` | Feedback summary (`team:write`) |
| GET | `/v1/teams/{teamId}/audit?limit` | Recent audit events (`team:write`) |
| GET | `/v1/teams/{teamId}/exports/plan.csv` | Schedule CSV; cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` against CSV injection |
| GET | `/v1/teams/{teamId}/exports/plan.pptx` | Executive summary deck (pptxgenjs) |
| POST | `/v1/assistant/messages` | `{ message, threadId? }`; returns text, threadId, verdict, pending approval; idempotent |
| POST | `/v1/assistant/approvals` | `{ threadId, approved }` (`team:write`) |
| GET | `/v1/knowledge/search?q&top` | Permission-filtered documents |

## MCP server (`apps/mcp-server`)

Built on the Model Context Protocol TypeScript SDK.

- **Transports**: stdio by default, which runs as `LOCAL_PRINCIPAL` (the developer) for local clients such as VS Code agents and Claude Desktop. `--http` serves stateless **Streamable HTTP** at `/mcp` on `MCP_PORT` (8091) with a per-request server bound to the caller's principal, plus `/healthz`. HTTP mode uses the same Entra or dev authenticator as the API.
- **Tools**: every READ tool the caller may use, annotated `readOnlyHint: true`, `openWorldHint: false`. Write tools are never exposed over MCP.
- **Resources**: `planner://teams/{teamId}/plan` (validated assessment) and `planner://data-health`.
- **Prompts**: `weekly-status` and `delivery-review`.
- **Copilot Studio**: add an MCP tool pointing at `https://<mcp-host>/mcp`, with OAuth against the API app registration.

Run it with `npm run start -w @planner/mcp-server` (stdio) or `npm run start:http -w @planner/mcp-server`.

## Web dashboard (`apps/web`)

Vite 8, React 19, Fluent UI v9, TanStack Query, React Router and React Flow. Pages are code-split.

| Page | Shows |
| --- | --- |
| Overview | Decision banner, KPIs (target, earliest completion, available hours, remaining effort, skill shortfall), capacity equation, critical path, simulated range, recommended actions (recovery plan badge), CSV and PowerPoint export |
| Capacity & skills | Per-person capacity table and skill-coverage heatmap |
| Dependencies | React Flow graph of dependencies and epic work, critical path highlighted |
| Scenarios | What-if form (defer, add leave, shift dependency) and baseline comparison |
| Forecast | P50/P85 range with calibration label, plus forecast accuracy so far |
| Risks | Risks by severity and the risk index |
| Assistant | Chat with thread memory and approve/reject for write actions |
| Knowledge | Permission-aware document search |
| Data health | As-of date, source refresh and health, recent audit events |

**Authentication** (`src/api.ts`):

- Inside Teams (`?inTeams=true`), it uses Teams SSO (`authentication.getAuthToken`).
- In the browser, it uses MSAL (`VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_TENANT_ID`, `VITE_API_SCOPE`, PKCE, session storage).
- Locally with no Entra settings, it sends no token; the dev API supplies a dev identity.

**Hosting**: `apps/web/Dockerfile` builds the SPA and serves it with unprivileged nginx on 8080.

- `/v1/` is proxied to `API_UPSTREAM`, with the upstream's own Host header and SNI (required for Container Apps).
- Responses carry a strict CSP and are frameable only by Teams, Office and Microsoft 365 hosts.
- Security headers: HSTS, `nosniff`, `no-referrer`, Permissions-Policy.
- `/healthz` is the health check; assets are cached for a year, and `index.html` is never cached.

**Tests**: jsdom tests render the app against the **real planning API** (Fastify `inject`) and run axe accessibility checks; Playwright E2E tests run in CI. See [testing.md](testing.md).

## CLI (`apps/cli`)

```text
npm run demo                                                          interactive assistant
npm run demo -w @planner/cli -- --ask "Can we deliver by Dec 17?"    one answer
npm run demo -w @planner/cli -- --list-tools                          tools and JSON schemas
npm run demo -w @planner/cli -- --tool get_critical_path              run a read-only tool (JSON out)
npm run demo -w @planner/cli -- --tool simulate_scenario --input '{"operations":[{"kind":"DEFER_WORK","workItemId":"TASK-3"}]}'
npm run check:jira | check:jira:details | check:workday | check:integrations
```

The CLI runs as `LOCAL_PRINCIPAL` (`MANAGER`, all teams). Write tools are disabled in tool mode because there is no approval step.
