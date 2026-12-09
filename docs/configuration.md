# Configuration reference

Configuration comes from environment variables, from `.env` locally (`@planner/platform/load-env`) or the container environment in Azure. `loadConfig()` validates everything with Zod **once at startup**: invalid values and incomplete combinations stop the process with a list of issues. Copy [`environment.example`](../environment.example) to `.env` to start; it contains every setting with comments.

In Azure, Bicep sets the infrastructure settings (marked **Azure** below). Your own settings go in `PLANNER_APP_SETTINGS_B64` and `PLANNER_SECRET_SETTINGS_B64`; secrets are stored in Key Vault (see [deployment.md](deployment.md#application-settings)).

## Runtime and planning scope

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` forbids `API_AUTH_MODE=dev`. **Azure:** `production` |
| `PORT` | 3978 | Teams bot port (each container's port in Azure) |
| `TEAMS_SKIP_AUTH` | `false` | `true` only for Agents Playground on localhost |
| `DATA_SOURCE` | `mock` | `mock`, `real` (Jira + Workday), or `hybrid` (live Jira with mock team/capacity/leave fallback) |
| `MOCK_SCENARIO` | `baseline` | `baseline`, `enriched`, `not-feasible`, `degraded`, `red-team` |
| `DATA_CACHE_TTL_SECONDS` | 300 | Cache for fetched datasets |
| `PLANNING_TEAM_ID`, `PLANNING_TEAM_NAME`, `PLANNING_EPIC_ID` | – | Required for real data. The demo uses team `phoenix`, epic `PDS-117632` |
| `PLANNING_WINDOW_START_DATE`, `PLANNING_WINDOW_END_DATE` | – | Set both or neither; end ≥ start |
| `PLANNING_HOURS_PER_WORKDAY`, `PLANNING_WORKDAYS_PER_WEEK` | 8, 5 | |
| `PLANNING_CAPACITY_GRANULARITY` | `AGGREGATE` | `AGGREGATE` answers only for the window end; `DAILY`/`WEEKLY` allow earlier dates |
| `HTTP_TIMEOUT_MS` | 15000 | Connector request timeout |

## Jira

`JIRA_BASE_URL`, `JIRA_EMAIL` (omit for Bearer), `JIRA_API_TOKEN` (**secret**), `JIRA_JQL`, `JIRA_REQUIRED_SKILLS_FIELD`, `JIRA_TARGET_DATE_FIELD`, `JIRA_SPRINT_FIELD`, `JIRA_CARRY_OVER_FIELD`, `JIRA_CURRENT_SPRINT_NAME`, `JIRA_STORY_POINTS_FIELD`, `JIRA_BOARD_ID` and `JIRA_WEBHOOK_SECRET` (**secret**). See [integrations.md](integrations.md#jira-cloud).

## Workday

`WORKDAY_TOKEN_URL`, `WORKDAY_REPORT_URL`, `WORKDAY_CLIENT_ID`, `WORKDAY_CLIENT_SECRET` (**secret**), `WORKDAY_DEFAULT_CAPACITY_HOURS` (160), `WORKDAY_ABSENCE_REPORT_URL` and `WORKDAY_CAPACITY_MODE` (`aggregate` or `calendar`).

## Aha!

`AHA_ENABLED` (false), `AHA_BASE_URL`, `AHA_API_TOKEN` (**secret**), `AHA_JIRA_INTEGRATION_FIELD`, `AHA_PRIORITY_CUSTOM_FIELD`, `AHA_FEATURE_QUERY` and `FEATURE_AHA_V3` (true). `AHA_ENABLED=true` requires the URL and token.

## Microsoft Graph (meeting load, SharePoint)

`FEATURE_MEETING_LOAD` (false), `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET` (**secret**; omit to use managed identity). The meeting-load feature requires the tenant and client id.

## Data platform

| Variable | Notes |
| --- | --- |
| `DATA_STORE` | `memory` (default, all in process) or `postgres`. **Azure:** `postgres` |
| `DATABASE_URL` | Required with `postgres`. **Azure:** `postgresql://<identity>@<server>.postgres.database.azure.com:5432/planner?sslmode=verify-full` |
| `DATABASE_AUTH` | `password` (default) or `entra`. **Azure:** `entra` |
| `DATABASE_APP_ROLES` | Migration job only: comma-separated identity names that receive data access |
| `MIGRATIONS_DIR` | Folder with SQL migrations for bundled apps (images: `/srv/migrations`) |
| `REDIS_URL` | Cache, idempotency and rate limits. **Azure:** Key Vault secret `redis-url` (`rediss://…:6380`) |
| `SERVICEBUS_NAMESPACE` / `SERVICEBUS_CONNECTION_STRING` | Prefer the namespace (managed identity). **Azure:** namespace |
| `BLOB_ACCOUNT_URL` / `BLOB_CONNECTION_STRING` | Prefer the account URL (managed identity). **Azure:** account URL |

## Sync worker

`SYNC_INTERVAL_SECONDS` (900; reconcile interval), `SYNC_WORKER_PORT` (8081; webhooks and `/healthz`).

## Forecast service

`FEATURE_FORECAST_SERVICE` (false) and `FORECAST_SERVICE_URL` (required when enabled). **Azure:** enabled, internal URL.

## Intelligence (models)

| Variable | Default | Notes |
| --- | --- | --- |
| `LLM_ENABLED` | `false` | Everything works without models |
| `LLM_PROVIDER` | `azure-foundry` | `azure-foundry`, `openai` or `openai-compatible` |
| `LLM_ENDPOINT` | – | Required unless `openai` |
| `LLM_API_KEY` | – | **Secret.** Empty means managed identity (Azure). Required for `openai` |
| `LLM_API_VERSION` | `2024-10-21` | Azure OpenAI API version |
| `LLM_ROUTER_MODEL`, `LLM_SPECIALIST_MODEL`, `LLM_REASONING_MODEL`, `LLM_FALLBACK_MODEL` | – | The specialist is required when enabled |
| `LLM_EMBEDDING_MODEL`, `LLM_EMBEDDING_DIMENSIONS` | `text-embedding-3-large`, 1536 | Dimensions must match the pgvector column (1536) |
| `LLM_TIMEOUT_MS` | 20000 | Per model call |
| `LLM_DAILY_TOKEN_BUDGET` | 2000000 | Enforced by `BudgetedChatModel` |
| `CONTENT_SAFETY_ENDPOINT`, `CONTENT_SAFETY_KEY` | – | Prompt Shields; an empty key means managed identity; unset uses the heuristic screen |
| `MCP_SERVERS` | – | JSON array of allowlisted external MCP servers |
| `FEATURE_WRITE_BACK` | `false` | Allows approved Jira comments and assignment proposals |

**Azure** sets `LLM_*` from the deployed models (router = first model, specialist = second, embedding = third) and the Content Safety endpoint.

## Knowledge

`FEATURE_KNOWLEDGE` (false; **Azure:** true), `KNOWLEDGE_INDEX` (`memory`, `postgres` or `azure-search`; **Azure:** `postgres` unless AI Search is enabled), `KNOWLEDGE_DOCS_DIR`, `AZURE_SEARCH_ENDPOINT`, `AZURE_SEARCH_KEY` (**secret**; empty means managed identity), `AZURE_SEARCH_INDEX` (`planner-knowledge`), `CONFLUENCE_BASE_URL`, `CONFLUENCE_EMAIL`, `CONFLUENCE_API_TOKEN` (**secret**), `CONFLUENCE_SPACE_IDS` and `SHAREPOINT_DRIVE_ID`.

## API, MCP and identity

| Variable | Default | Notes |
| --- | --- | --- |
| `API_PORT` | 8090 | |
| `API_AUTH_MODE` | `dev` | `entra` in every shared environment; `dev` is refused in production |
| `ENTRA_TENANT_ID`, `ENTRA_API_AUDIENCE` | – | Required for `entra`. The audience is the API app registration client id |
| `API_ALLOWED_ORIGINS` | – | Comma-separated CORS allowlist |
| `API_PUBLIC_URL` | – | Advertised in OpenAPI (APIM gateway URL in Azure) |
| `API_RATE_LIMIT_PER_MINUTE` | 120 | Per caller; raise only for load tests |
| `MCP_PORT` | 8091 | Streamable HTTP `/mcp` |
| `DASHBOARD_URL` | – | Links in cards |
| `TEAMS_DEFAULT_ROLE` | `TEAM_LEAD` | Role for Teams users without an assignment |
| `TEAMS_ROLE_ASSIGNMENTS` | – | JSON object keyed by Entra object id, e.g. `{"<object-id>":["MANAGER"]}` |

The Teams SDK also reads `CLIENT_ID`, `CLIENT_SECRET`, `TENANT_ID` and `MANAGED_IDENTITY_CLIENT_ID` (Azure sets the managed identity values).

## Dashboard build settings (public, baked in at build time)

`VITE_API_URL` (empty means same origin), `VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_TENANT_ID`, `VITE_API_SCOPE` (`api://<client id>/access_as_user`) and `VITE_TEAM_ID` (`phoenix`). Leave the Entra values empty for local dev auth. The nginx container reads `API_UPSTREAM` at start.

## Operations

`APPLICATIONINSIGHTS_CONNECTION_STRING` (enables OpenTelemetry export; **Azure:** set), `TELEMETRY_SAMPLING_RATIO` (1), `OTEL_SERVICE_NAME` (**Azure:** per app), `AZURE_CLIENT_ID` (**Azure:** the app's managed identity, used by `DefaultAzureCredential`), and `FEATURE_PROACTIVE_ALERTS` (false; **Azure:** true) for Teams alerts and the Monday digest.

## Feature flags

| Flag | Variable | Default | Effect |
| --- | --- | --- | --- |
| `llm` | `LLM_ENABLED` | off | Model routing, extraction and rewording |
| `writeBack` | `FEATURE_WRITE_BACK` | off | Approved Jira write-back |
| `meetingLoad` | `FEATURE_MEETING_LOAD` | off | Graph team meeting load |
| `knowledge` | `FEATURE_KNOWLEDGE` | off | Knowledge ingestion and search |
| `forecastService` | `FEATURE_FORECAST_SERVICE` | off | Python effort quantiles |
| `ahaV3` | `FEATURE_AHA_V3` | on | Aha! v3 API with v1 fallback |
| `proactiveAlerts` | `FEATURE_PROACTIVE_ALERTS` | off | Teams alerts and weekly digest |

## Validation rules enforced at startup

- `DATA_SOURCE=real` requires the planning team, epic, Jira URL and token, and Workday token URL, report URL, client id and secret.
- `DATA_SOURCE=hybrid` requires the planning team, epic, Jira URL and token. Workday credentials are optional and unused. Each live Jira assignee gets a simulated planning profile: skills from `JIRA_REQUIRED_SKILLS_FIELD` and issue text, an inferred role, calendar capacity from the planning window with one hour of daily overhead, and illustrative leave. All of it is labelled simulated until Workday is connected; `MOCK_SCENARIO` selects the fallback planning defaults.
- `AHA_ENABLED=true` requires `AHA_BASE_URL` and `AHA_API_TOKEN`. `FEATURE_FORECAST_SERVICE=true` requires `FORECAST_SERVICE_URL`. `FEATURE_MEETING_LOAD=true` requires `GRAPH_TENANT_ID` and `GRAPH_CLIENT_ID`.
- `DATA_STORE=postgres` requires `DATABASE_URL`.
- `API_AUTH_MODE=entra` requires `ENTRA_TENANT_ID` and `ENTRA_API_AUDIENCE`. `API_AUTH_MODE=dev` with `NODE_ENV=production` is rejected.
- `LLM_ENABLED=true` requires `LLM_SPECIALIST_MODEL`, plus `LLM_ENDPOINT` (or `LLM_API_KEY` for `openai`).
- `MCP_SERVERS` must be a JSON array, and `TEAMS_ROLE_ASSIGNMENTS` a JSON object.
- Planning window dates must be set together and in order. `DATABASE_APP_ROLES` must be comma-separated identity names.

## Azure deployment variables (azd / GitHub)

These are read by `infra/main.parameters.json`, not by the apps: `AZURE_ENV_NAME`, `AZURE_LOCATION`, `AZURE_STAGE` (`dev`/`test`/`prod`), `AZURE_API_APP_ID`, `PLANNER_DATA_SOURCE`, `PLANNER_LLM_ENABLED`, `PLANNER_PROACTIVE_ALERTS`, `PLANNER_ENABLE_APIM`, `PLANNER_ENABLE_AI_SEARCH`, `PLANNER_APIM_PUBLISHER_EMAIL`, `PLANNER_APP_SETTINGS_B64`, `PLANNER_SECRET_SETTINGS_B64`, and `SERVICE_<APP>_RESOURCE_EXISTS` (set automatically). See [deployment.md](deployment.md).
