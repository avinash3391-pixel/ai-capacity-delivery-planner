# Operations

Runbooks and observability for a deployed environment. For first-time deployment, see [deployment.md](deployment.md).

## Health endpoints

| Service | Endpoint | Notes |
| --- | --- | --- |
| planning-api | `GET /v1/health` | Unauthenticated; used by probes and CD smoke tests |
| mcp-server | `GET /healthz` | HTTP mode only |
| teams-bot | `GET /` | Returns service name and messaging endpoint |
| sync-worker | `GET /healthz` | Also hosts `POST /webhooks/jira` |
| forecast-service | `GET /healthz` | Internal ingress only |
| web | `GET /healthz` | nginx |

Container Apps liveness and readiness probes use these paths once the real image is deployed. Health-check traffic is excluded from request telemetry.

## Telemetry

Every Node container starts with `node --import ./dist/instrumentation.js dist/index.js`. When `APPLICATIONINSIGHTS_CONNECTION_STRING` is set, the preload starts the Azure Monitor OpenTelemetry distro: ESM loader hooks are registered first, and ingestion uses Entra with the app's managed identity. Without that setting it is a no-op. A failure to start telemetry never stops the service.

**Captured:**

- Incoming HTTP, Azure SDK, PostgreSQL and Redis spans (auto-instrumented).
- Manual spans: connector calls (`<service> <METHOD>`), tool calls (`tool <name>`), model calls (`chat <model>` with `gen_ai.*` token usage), assistant turns (`assistant.turn` with intent, router, model use, verdict, validation outcome, approval), and worker jobs (`worker <topic>`).
- Metrics:
  - `planner.operation.duration` (ms; by operation and outcome)
  - `planner.events` (e.g. `assistant.turn`, `tool.error` by code)
  - `planner.llm.tokens` (by model and input/output)
- Logs: structured JSON on stdout (`log()`), with `traceId` and `spanId` for correlation, shipped by Container Apps to Log Analytics.

**Never captured:**

- prompts or completions;
- secrets (bearer and basic tokens, JWTs, `token=`, `password=`, `client_secret` patterns);
- e-mail addresses;
- URL query strings.

A span processor and the `log()` helper both scrub these before export. Sampling is set by `TELEMETRY_SAMPLING_RATIO`.

### Useful queries (Log Analytics)

```kusto
// Assistant turns by verdict and whether the model was used (last 24 h)
customMetrics
| where name == "planner.events" and timestamp > ago(24h)
| extend event = tostring(customDimensions["planner.event"]), verdict = tostring(customDimensions["verdict"]), usedModel = tostring(customDimensions["used_model"])
| where event == "assistant.turn"
| summarize turns = sum(valueCount) by verdict, usedModel

// Slowest planner operations
customMetrics
| where name == "planner.operation.duration" and timestamp > ago(1h)
| extend op = tostring(customDimensions["planner.operation"])
| summarize p95 = percentile(value, 95), calls = sum(valueCount) by op
| order by p95 desc

// Connector failures
dependencies
| where timestamp > ago(1h) and success == false
| summarize failures = count() by name, resultCode

// Errors with trace correlation
ContainerAppConsoleLogs_CL
| where Log_s has "\"level\":\"error\""
| project TimeGenerated, ContainerAppName_s, Log_s
```

## Runbooks

### Deploy, promote, roll back

- Normal path: merge to `main`; CI runs, then CD deploys `dev`, `test` and `prod` (prod waits for a reviewer).
- Manual: run the **CD** workflow (`workflow_dispatch`).
- Roll back: redeploy the previous commit, or `az containerapp update -n <app> -g <rg> --image <previous-image>`. Prefer forward fixes for schema changes.

### Run migrations manually

```bash
azd env select <env>
sh infra/scripts/migrate.sh                       # uses the running planning-api image
MIGRATION_IMAGE=<acr>/<repo>:<tag> sh infra/scripts/migrate.sh
az containerapp job execution list -g <rg> -n <job> -o table
```

Logs: Log Analytics → `ContainerAppConsoleLogs_CL` filtered by the job name. Locally: `npm run migrate -w @planner/planning-api` with `DATA_STORE=postgres`.

### Rotate or add a secret

Secrets live in Key Vault (`AZURE_KEY_VAULT_NAME`).

- **Through the pipeline (preferred):** update `PLANNER_SECRET_SETTINGS_B64` and run `azd provision` or CD.
- **Emergency:** run `az keyvault secret set --vault-name <kv> -n jira-api-token --value …`, then restart the revisions so apps re-read the reference: `az containerapp revision restart`.

Rotate the Redis key in the cache, then re-provision; Bicep rewrites `redis-url`.

### Grant or change access

- Entra roles: in *Enterprise applications → capacity-planner → Users and groups*, assign `Planner.*` roles to groups.
- Teams-only role overrides: `TEAMS_ROLE_ASSIGNMENTS` (object id → roles) in app settings.

### Enable or disable proactive Teams messages

Set `PLANNER_PROACTIVE_ALERTS=true|false`, then `azd provision`. When disabled, alerts are still evaluated and audited (`alerts.evaluated`, `sent: 0`).

The digest goes out on Mondays from 08:00 UTC, once per ISO week (idempotency key `digest:<team>:<week>`). Each alert repeats at most weekly (key `alert:<team>:<hash>`).

### Messages stuck or dead-lettered

1. Service Bus → topic `planner-events` → subscription → check *Dead-letter* counts.
2. Find the cause: Log Analytics `service bus processing failed` (entity path and error), plus worker spans `worker <topic>` with status error.
3. After fixing, resubmit dead-lettered messages (Service Bus Explorer). Consumers are idempotent, so resubmission is safe.

### Sync looks stale or a source is down

1. `GET /v1/teams/<team>/data-health` (or the dashboard **Data health** page) shows the as-of date, refresh times and `sourceHealth`.
2. Connector spans (`Jira GET` and others) show status codes. `CircuitOpenError` means 5 consecutive failures; the circuit half-opens after 60 s.
3. Validate credentials with the `check:*` CLI commands, using the same settings.

Assessments say `NOT_ENOUGH_DATA` with `SOURCE_UNAVAILABLE` or `STALE_SOURCE_DATA` rather than answering with bad data.

### Audit export and legal hold

- Files: storage container `audit-export`, `<team>/<yyyy-mm-dd>.jsonl`, written once per day by the worker (hourly check for yesterday).
- The immutability policy is created **unlocked**, so retention can still be adjusted. After compliance review, lock it (portal: container → *Access policy*, or `az storage container immutability-policy lock`). **Locking cannot be undone.**
- Query recent events: `GET /v1/teams/<team>/audit?limit=50` (managers and admins).

### Forecast accuracy and feedback

- `GET /v1/teams/<team>/calibration`, or the dashboard Forecast page, shows status, checked forecasts, average miss, bias and P85 coverage. `OPTIMISTIC` means forecasts finish late: treat dates with extra caution, and consider re-estimating or investigating carry-over.
- `GET /v1/teams/<team>/feedback?days=30` shows negative ratings by intent. Investigate intents with many negatives using the golden evals and conversation traces.

### Load test

```bash
k6 run -e API_URL=https://<api> -e TOKEN=<token> tests/load/planning-api.k6.js     # VUS=20 by default
```

Thresholds: error rate under 1 %, checks above 99 %, p95 capacity under 500 ms, assessment under 1.5 s, scenario under 2 s. The single-token test hits the per-caller rate limit unless `API_RATE_LIMIT_PER_MINUTE` is raised in that environment.

### Security scan

CD runs an OWASP ZAP baseline against the dev dashboard. Accepted findings are in `.zap/rules.tsv`, each with a reason. Review new findings before adding them there.

## Scaling and limits

- planning-api, mcp-server and the bot scale on HTTP concurrency (50 per replica).
- **The sync worker must stay at one replica**: its timers (reconcile, outbox, audit export, digest) assume a singleton.
- Forecasts are seeded, so results are reproducible. They cost about 500 schedule simulations, cached per dataset hash and engine version.
- Model usage is bounded by `LLM_DAILY_TOKEN_BUDGET`; past the budget, answers stay deterministic.

## Backups and retention

- PostgreSQL: automated backups (7 days dev/test; 35 days geo-redundant in prod) with point-in-time restore.
- Storage: blob soft delete 14 days; the audit container is WORM.
- Not yet automated: retention for plan snapshots and conversation checkpoints. See [roadmap.md](roadmap.md).
