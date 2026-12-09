# Integrations

All enterprise sources are **read-only** except the approved Jira write-back. Credentials never reach models, and responses are redacted before logging.

## How data is assembled

`createPlanningDatasetProvider()` returns the mock provider (`DATA_SOURCE=mock`, scenario `MOCK_SCENARIO`) or `EnterprisePlanningDatasetProvider` (`DATA_SOURCE=real`). Real and mock records are never mixed unless `DATA_SOURCE=hybrid` is explicitly selected. In hybrid mode live Jira work and metadata are combined with a simulated team profile and the result is labeled `HYBRID`. The roster contains the unique live Jira assignees (account id and display name stay authoritative, so assigned work reduces their bandwidth). For each person, `createHybridMockPlanningDataset()` derives skills from `JIRA_REQUIRED_SKILLS_FIELD` and from issue titles, descriptions and labels (React Native, React, TypeScript, Java, Node.js, APIs, QA automation, API testing, SQL, Kubernetes, CI/CD, cloud); it records the evidencing Jira keys and the source `SIMULATED`. It then infers a role (marked "(inferred)"), applies calendar capacity from the planning window with one hour of daily overhead, and adds deterministic illustrative leave. People without technical evidence get a generic `Software Delivery` capability. Nothing is presented as Workday data: answers label skills as simulated and say Workday is not connected. Locations, managers, FTE and extra team members are never invented. The enterprise provider:

1. Loads Jira, Workday, Aha! (optional) and Graph meeting load (optional) **in parallel with `Promise.allSettled`**.
2. Records `sourceHealth` per source (`OK`, `DEGRADED`, `DOWN`, with a message) and `sourceTimestamps`. Failed optional sources degrade the answer; failed required data leads to `NOT_ENOUGH_DATA` (`SOURCE_UNAVAILABLE`) instead of a guess.
3. Joins people across systems with the identity **crosswalk** (`employee.externalIds.jira/entra/email`).
4. Adds skill evidence from completed Jira work (`withHistorySkillEvidence`).
5. Validates the result against the canonical Zod schema.

Real mode needs at least `PLANNING_TEAM_ID`, `PLANNING_TEAM_NAME`, `PLANNING_EPIC_ID`, `JIRA_BASE_URL`, `JIRA_API_TOKEN` and the four `WORKDAY_*` OAuth/report settings; startup fails with a list of missing keys otherwise. Hybrid mode needs the planning team/epic and Jira settings, but deliberately does not require Workday credentials; capacity, leave and team data come from mock fallback.

## Resilient HTTP client

`ResilientHttpClient` (`connectors/src/http.ts`) is used by every connector:

- Per-request timeout (`HTTP_TIMEOUT_MS`, default 15 s) and a configurable user agent.
- Bounded retries (3) **only for idempotent requests**, on 408, 425, 429 and 5xx, with full-jitter exponential backoff. `Retry-After` (seconds or date) and `X-Ratelimit-Reset` are honoured.
- Circuit breaker: opens after 5 consecutive failures, half-opens after 60 s, and raises `CircuitOpenError`.
- Error bodies are trimmed and `redact()`ed (bearer and basic tokens, `client_secret`, `password`, `api_key`, `token`). Optional Zod validation of payloads.
- Each request is a telemetry span named `<service> <METHOD>`, with the URL stripped of its query string.

## Jira Cloud

| Setting | Notes |
| --- | --- |
| `JIRA_BASE_URL`, `JIRA_API_TOKEN`, `JIRA_EMAIL` | With an email: API-token Basic auth. Without: Bearer (OAuth). |
| `JIRA_JQL` | Optional. Defaults to the primary epic and its direct children. |
| `JIRA_REQUIRED_SKILLS_FIELD`, `JIRA_TARGET_DATE_FIELD`, `JIRA_SPRINT_FIELD`, `JIRA_CARRY_OVER_FIELD`, `JIRA_STORY_POINTS_FIELD` | Custom field ids. The sprint field must return the sprint name; carry-over a boolean or Yes/No. |
| `JIRA_CURRENT_SPRINT_NAME` | Exact current sprint name, for bandwidth answers. |
| `JIRA_BOARD_ID` | Agile board for sprint history (committed, completed, carried-over hours). |
| `JIRA_WEBHOOK_SECRET` | HMAC secret for `POST /webhooks/jira` on the sync worker. |

What the provider reads: issues with type, status, priority, assignee, description, parent epic, time tracking (seconds to hours), story points, and custom fields. In-scope `Blocks` links become `blockedByWorkItemIds`; blockers outside the scope become dependencies with an unknown forecast. Changelog-derived carry-over counts and start dates come from the issue history. Completed work (estimate vs actual) feeds forecasting, estimation and skill evidence.

**Webhooks**: the sync worker verifies `X-Hub-Signature` (HMAC-SHA256 of the raw body) and enqueues `source.changed`. Unsigned or wrong signatures get 401.

**Write-back** (`JiraCommentWriter`): comments and assignment proposals, only with `FEATURE_WRITE_BACK=true` plus approval.

Check connectivity without printing secrets or names: `npm run check:jira` and `npm run check:jira:details` (normalized fields and dependencies).

## Workday

OAuth client credentials (`WORKDAY_TOKEN_URL`, `WORKDAY_CLIENT_ID`, `WORKDAY_CLIENT_SECRET`) and a JSON custom report (`WORKDAY_REPORT_URL`).

### Custom report contract

Give the report columns these aliases. The response can be a JSON array, or rows under `Report_Entry` or `data`.

| Alias | Required | Meaning |
| --- | :---: | --- |
| `employeeId` | yes | Jira assignee account id, or the crosswalk id |
| `employeeName` | yes | Display name |
| `teamId` | yes | Team matched by `PLANNING_TEAM_ID` |
| `role` | no | Role or title |
| `capacityHours` | no | Capacity in the window (aggregate mode); defaults to `WORKDAY_DEFAULT_CAPACITY_HOURS` |
| `unavailableHours` | no | Approved unavailable hours in the window |
| `committedHours` | no | Existing committed hours in the window |
| `skills` | no | Array of skill objects, or comma-separated `name|level|years` |

Skill levels: `BEGINNER`, `INTERMEDIATE`, `ADVANCED`, `EXPERT`. Manager-validated skills are tagged `MANAGER_VALIDATED`.

**Capacity modes** (`WORKDAY_CAPACITY_MODE`):

- `aggregate` (default) uses the report's hours for the window.
- `calendar` computes capacity from FTE, the working calendar and absences. Absences come from `WORKDAY_ABSENCE_REPORT_URL`, which carries **dates only, never reasons**. `calendar` mode enables date-level answers.

Privacy: request only identifiers, team, role, approved skills and planning availability. Never send leave reasons, medical or unrelated HR attributes.

Check with `npm run check:workday`, and `npm run check:integrations` for the end-to-end join. The join check fails when Jira assignees do not match Workday employees.

## Aha!

`AHA_ENABLED=true`, `AHA_BASE_URL`, `AHA_API_TOKEN`. Features linked to Jira through an integration field (`AHA_JIRA_INTEGRATION_FIELD`, by name or key; otherwise any value shaped like a Jira key) override:

- the **priority** (`AHA_PRIORITY_CUSTOM_FIELD`; Jira priority is kept when empty);
- the **target date**: the feature due date, or the release date.

`FEATURE_AHA_V3=true` (default) uses v3 cursor pagination and falls back to v1 automatically on 400, 404 or 422 (`lastApiVersion` records which was used). `AHA_FEATURE_QUERY` filters features.

## Microsoft Graph: team meeting load

With `FEATURE_MEETING_LOAD=true` and `GRAPH_TENANT_ID`/`GRAPH_CLIENT_ID` (plus `GRAPH_CLIENT_SECRET` or managed identity), `GraphMeetingLoadProvider` reads free/busy for the team. It produces **one team-level number: average meeting hours per working day**. No subjects, attendees or individual figures are stored. The value becomes the default recurring overhead in capacity and drives the `MEETING_OVERLOAD` risk (over 30 % of the day).

## Knowledge sources

| Source | Settings | Notes |
| --- | --- | --- |
| Markdown repository | `KNOWLEDGE_DOCS_DIR` | Policies, ADRs, runbooks in a folder |
| Confluence Cloud (v2 API) | `CONFLUENCE_BASE_URL`, `CONFLUENCE_EMAIL`, `CONFLUENCE_API_TOKEN`, `CONFLUENCE_SPACE_IDS` | Pages from the listed spaces |
| SharePoint / OneDrive | `SHAREPOINT_DRIVE_ID` (+ Graph credentials) | Graph delta query; item permissions become ACLs |
| Jira text | Jira settings | Issue text as searchable context |
| Azure AI Search (optional index) | `KNOWLEDGE_INDEX=azure-search`, `AZURE_SEARCH_ENDPOINT`, `AZURE_SEARCH_KEY` or managed identity, `AZURE_SEARCH_INDEX` | Alternative to the pgvector index |

## Forecast service (Python)

`apps/forecast-service` is a FastAPI app with `GET /healthz` and `POST /v1/effort-quantiles`. It is enabled with `FEATURE_FORECAST_SERVICE=true` and `FORECAST_SERVICE_URL`. `ForecastServiceClient` calls it; `effortQuantilesWithFallback()` uses the TypeScript implementation whenever the service is disabled or failing. Tests: `pytest` in `apps/forecast-service`.

## External MCP servers (context only)

`MCP_SERVERS` is a JSON array: `[{"name":"status","url":"https://…","allowedTools":["incidents"]}]`. Only allowlisted tools are called, and results are treated as untrusted, non-authoritative context.
