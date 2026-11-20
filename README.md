# AI Capacity & Delivery Planner

Teams-first MVP for **Crystal Ball 2026 — India & APAC**.

The agent answers engineering planning questions using deterministic capacity, skill, dependency, and recommendation logic. Before a delivery answer is released, it validates requested versus configured dates, planning-window scope, capacity arithmetic, source freshness, references, and epic-to-child effort. The current version requires no model credentials and contains no trained model; the optional wording reviewer is disabled by default.

The default mock data is a reproducible planning snapshot as of **November 20, 2026**, with a capacity window from **November 20 through December 17, 2026**. Its employee leave periods and work records are illustrative, fixed demo records, not actual schedules or live Jira data. The real Workday connector currently does not provide employee-specific leave dates.

Work-item examples include Jira-style keys, descriptions, assignees, issue types, sprint names, parent-epic links, and carry-over information. The linked child remaining effort reconciles to the epic estimate so the demo does not combine unrelated totals.

Bandwidth questions are interpreted as **current-sprint-only**, never annual capacity. The response summarizes remaining estimated effort and does not claim unallocated sprint availability unless date-granular capacity data is connected. Aggregate capacity cannot be reused as availability for an earlier requested date.

## What is implemented in v0.1

- Microsoft Teams SDK message handler.
- Local Microsoft 365 Agents Playground support.
- Terminal/CLI demo mode that does not require Teams.
- Mock Jira-style work items.
- Work overview responses for assignees, Jira keys, descriptions, bugs, sprint names, and explicitly marked carry-over items.
- Mock Workday-style employee skills and availability.
- Mock Aha!-style business/planning context represented through the POFC epic.
- Capacity calculation.
- Skill matching, including the hidden React Native skill scenario.
- Dependency risk detection.
- Explainable delivery health score.
- Read-only recovery recommendations.
- Requested-date and delivery-forecast intent separation.
- Pre-answer evidence validation and manager-readable response formatting.
- Optional reviewer adapter with timeout handling and a protected-fact grounding gate.
- Interfaces/placeholders for future Jira, Aha!, Workday, and calendar connectors.
- Unit and adversarial tests for planning and response safety.

> **Design principle:** deterministic code calculates capacity, skills, dependencies, risks, and validation outcomes. An optional model can only rephrase approved evidence; it cannot calculate dates or hours, change a verdict, invent a forecast, or claim a delivery probability. Validation failure, timeout, or model disagreement falls back to the canonical response.

See [Architecture and Data Flow Diagrams](.github/modernize/assessment/engines/facts/architecture-diagram.md) for the application architecture, component relationships, runtime data flow, technology stack, and component inventory.

---

## 1. Prerequisites

Install:

1. **Node.js 20 or later**
2. **npm** (comes with Node.js)
3. **Git** (recommended)

For local Teams-style testing, also install the Microsoft 365 Agents Playground:

```bash
npm install -g @microsoft/m365agentsplayground
```

For real Microsoft Teams registration/sideloading, also install the Teams Developer CLI:

```bash
npm install -g @microsoft/teams.cli
teams --version
```

---

## 2. Get the project

If you received this project as a ZIP:

```bash
unzip ai-capacity-delivery-planner.zip
cd ai-capacity-delivery-planner
```

If it is in Git:

```bash
git clone <your-repository-url>
cd ai-capacity-delivery-planner
```

---

## 3. Install dependencies

From the project root:

```bash
npm install
```

---

## 4. Create local environment file

### macOS / Linux

```bash
cp environment.example .env
```

### Windows PowerShell

```powershell
Copy-Item environment.example .env
```

The default development file should contain:

```env
PORT=3978
NODE_ENV=development
TEAMS_SKIP_AUTH=true
```

`TEAMS_SKIP_AUTH=true` is deliberately provided only for local Playground testing. Do **not** use it in production or when exposing the agent publicly.

---

## 5. Fastest test: run the planner in the terminal

This validates the actual planning logic without Teams, tunnels, Azure, Jira, Workday, or an LLM.

```bash
npm run demo
```

You should see:

```text
AI Capacity & Delivery Planner — Local CLI Demo
Type "help" for examples or "exit" to quit.
```

Try these questions:

```text
Can we deliver POFC Mobile by December 17, 2026?
Can we deliver POFC Mobile by November 30?
When can we deliver the POFC app?
Show team capacity
Who has React Native experience?
Recommend the best recovery plan
Who is working on what?
What is our bandwidth for the current sprint?
Show open bugs
What carried over from last sprint?
```

The recorded demo uses the `baseline` scenario. To exercise the richer staffing, portfolio, blocked-work, and platform-skill data, set the scenario before starting the process:

```powershell
$env:MOCK_SCENARIO = 'enriched'
npm run demo
```

In the enriched scenario, try:

```text
Who has Kubernetes expertise?
Who is on the team?
What is carried over from last sprint?
Recommend the best recovery plan
```

Mock scenarios (`MOCK_SCENARIO`): `baseline` (AT RISK, closable by one action), `enriched` (AT RISK from a late dependency), `not-feasible` (React Native skill crunch) and `degraded` (missing dependency forecast, stale data: NOT ENOUGH CURRENT DATA). All use a fixed `2026-11-20` as-of snapshot. Environment selection does not change or persist the mock dataset.

Type:

```text
exit
```

to stop the CLI.

---

## 6. Run automated tests

```bash
npm test
```

The tests verify:

- calendar-based capacity (weekends, holidays, leave, FTE, overhead),
- skill-aware allocation and shortfall,
- day-by-day schedule and critical path,
- scenario-evaluated recommendations and recovery plan,
- pre-answer validation and the golden evals.

Expected important mock values (baseline):

```text
Capacity: 640 h gross - 40 h leave - 75 h recurring overhead - 40 h other assigned work = 485 h available
POFC Mobile remaining effort: 301 h (pooled balance 184 h surplus)
Skill-aware shortfall: 12 h React Native (only Resource B qualifies)
Earliest calculable completion: 2026-12-21 (driven by TASK-3 -> TASK-4)
Recovery: defer TASK-3 -> completion 2026-12-17, verdict AT RISK
Baseline as-of date: 2026-11-20
Configured target: 2026-12-17
Planning window: 2026-11-20 to 2026-12-17 (DAILY granularity)
```

The manager reply labels every total with its period. An earlier date such as `2026-11-30` is assessed against its own shorter period (NOT FEASIBLE). “When can we deliver?” returns the scheduled earliest completion; with a missing dependency forecast it returns **not determinable** instead of inventing a date.

---

## 7. Type-check/build the project

Run:

```bash
npm run typecheck
```

and optionally:

```bash
npm run build
```

Compiled JavaScript is written to `dist/`.

---

## 8. Start the Teams agent locally

Run:

```bash
npm run dev
```

The Teams SDK server should listen on:

```text
http://localhost:3978
```

The Teams messaging endpoint is:

```text
http://localhost:3978/api/messages
```

Keep this terminal running.

---

## 9. Test locally with Microsoft 365 Agents Playground

Open a **second terminal** and run:

```bash
agentsplayground -e http://localhost:3978/api/messages -c emulator
```

The Playground normally opens in the browser at:

```text
http://localhost:56150
```

Send:

```text
Can we deliver POFC Mobile by December 17, 2026?
```

The agent should return a decision-first assessment with explicit dates, a scoped capacity equation, risks, actions, and data status. Then send `Can we deliver POFC Mobile by November 30?` to verify that aggregate capacity is not incorrectly reused for an earlier date.

Other useful prompts:

```text
Who has React Native experience?
Show team capacity
Recommend the best recovery plan
```

### Important security note

The Microsoft 365 Agents Playground sends unauthenticated local requests, which is why `.env` uses:

```env
TEAMS_SKIP_AUTH=true
```

Never deploy the application with this setting enabled.

---

# 10. Run the agent inside real Microsoft Teams

You do **not** need this section for the first local Crystal Ball demo. Use it when you want the agent installed in Teams.

## 10.1 Disable local authentication bypass

Change `.env`:

```env
TEAMS_SKIP_AUTH=false
```

## 10.2 Sign in with the Teams Developer CLI

```bash
teams login
teams status
```

Your Microsoft 365 tenant must allow application development/sideloading according to your organization's policies.

## 10.3 Start a public HTTPS tunnel

Teams cannot call `localhost` directly. Use an approved tunnel such as Microsoft Dev Tunnels or ngrok.

Example conceptually:

```text
https://your-tunnel-host.example -> http://localhost:3978
```

Keep the tunnel running.

## 10.4 Register the Teams bot/application

From the project root:

```bash
teams app create \
  --name ai-capacity-delivery-planner \
  --endpoint https://<tunnel-host>/api/messages \
  --env .env
```

On Windows PowerShell, you can put the command on one line:

```powershell
teams app create --name ai-capacity-delivery-planner --endpoint https://<tunnel-host>/api/messages --env .env
```

The CLI should create/register the required Teams application resources, print a Teams App ID, write the generated credentials to `.env`, and provide an **Install in Teams** link.

Do not commit the resulting `.env` file.

## 10.5 Start the application

```bash
npm run dev
```

Ensure the tunnel is still forwarding to port `3978`.

## 10.6 Install in Teams

Open the **Install in Teams** link returned by `teams app create` and choose **Add**.

If you need the install link later:

```bash
teams app list
teams app get <teamsAppId> --install-link
```

Now open the agent in Teams and send:

```text
Can we deliver POFC Mobile by December 17, 2026?
```

---

# 11. Current demo scenario

The default mock dataset models **Team Phoenix** as the stable baseline for the recorded demo.

## Team

| Resource | Key skills | Current planning condition |
|---|---|---|
| Resource A | Java, Spring Boot | Significant unavailability; critical Java task |
| Resource B | Java, React, **React Native** | React Native experience exists from project history; lower-priority Java work |
| Resource C | React, TypeScript | Frontend capacity |
| Resource D | QA Automation, API Testing | QA capacity |

The optional `enriched` scenario adds a part-time associate engineer, a platform engineer with Kubernetes and CI/CD expertise, portfolio items, blocked and completed work, carry-over progress, mixed skill sources, and additional dependency context. It is selected with `MOCK_SCENARIO=enriched` and does not mutate the baseline fixture.

## POFC Mobile

The `PDS-117632` mock epic is a fixed snapshot as of November 20, 2026 and requires:

- React Native
- Java
- QA Automation
- 285 remaining hours
- linked child work that totals 285 remaining hours
- configured target date: 17 December 2026
- aggregate capacity window: 20 November through 17 December 2026

The mock POFC Backend API is required by 14 December but is forecast for 16 December, so the planner detects a dependency risk. The configured target is the end of the aggregate capacity window; it is not automatically an earliest-delivery forecast.

This dataset demonstrates the Crystal Ball story where a manager may believe the team lacks mobile skills, while the planning system discovers that **Resource B already has React Native experience from previous project history**.

---

# 12. Project structure

```text
ai-capacity-delivery-planner/
├── src/
│   ├── agent/
│   │   ├── intent.ts            # date-aware intent recognition
│   │   ├── response-renderer.ts # manager-readable canonical replies
│   │   └── service.ts           # conversational response orchestration
│   ├── connectors/
│   │   ├── interfaces.ts        # connector contracts
│   │   ├── mock-connectors.ts   # mock enterprise data providers
│   │   └── real-connectors.ts   # Jira and Workday REST providers
│   ├── data/
│   │   ├── mock-data.ts         # Crystal Ball demonstration dataset
│   │   └── provider.ts          # mock/real runtime data selection
│   ├── domain/
│   │   ├── assessment.ts        # validation and evidence contracts
│   │   └── types.ts             # normalized enterprise planning model
│   ├── intelligence/
│   │   ├── grounding-gate.ts    # protected-fact response validation
│   │   └── response-reviewer.ts # optional wording-review adapter
│   ├── planning/
│   │   ├── capacity.ts
│   │   ├── skills.ts
│   │   ├── risks.ts
│   │   ├── recommendations.ts
│   │   └── planner.ts
│   ├── validation/
│   │   └── response-validator.ts # pre-answer evidence checks
│   ├── cli.ts                   # terminal demo
│   └── index.ts                 # Microsoft Teams entry point
├── tests/
│   └── planner.test.ts
├── environment.example
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

---

# 13. How a request currently flows

```text
Manager in Teams / Playground
          |
          v
src/index.ts
          |
          v
CapacityPlannerAgent
          |
          +--> detectIntent() + requested-date extraction
          |
          +--> load normalized planning dataset
          +--> calculateCapacity()
          +--> findSkillCandidates()
          +--> detectRisks()
          +--> generateRecommendations()
          |
          +--> validateDeliveryAssessment()
          +--> render manager-readable evidence
          +--> optional response reviewer
          +--> protected-fact grounding gate
          |
          v
Validated Teams response or deterministic fallback
```

The current natural-language layer is intentionally rule based. This lets us validate the planning engine before introducing an LLM.

---

# 14. Use real Jira and Workday data

Set `DATA_SOURCE=real` to replace the demonstration dataset with Jira work items and Workday employees. The planner fails at startup when a required setting is missing; it never silently mixes real and mock records.

Copy `environment.example` to `.env`, then configure:

```env
DATA_SOURCE=real
PLANNING_TEAM_ID=<Workday team ID>
PLANNING_TEAM_NAME=<display name>
PLANNING_EPIC_ID=<Jira epic key>
PLANNING_WINDOW_START_DATE=2026-11-20
PLANNING_WINDOW_END_DATE=2026-12-17
PLANNING_HOURS_PER_WORKDAY=8
PLANNING_WORKDAYS_PER_WEEK=5
PLANNING_CAPACITY_GRANULARITY=AGGREGATE

JIRA_BASE_URL=https://<your-company>.atlassian.net
JIRA_EMAIL=<Atlassian account email>
JIRA_API_TOKEN=<secret>
JIRA_JQL=
JIRA_REQUIRED_SKILLS_FIELD=customfield_10050
JIRA_TARGET_DATE_FIELD=customfield_10051
JIRA_SPRINT_FIELD=<Jira sprint custom field ID>
JIRA_CARRY_OVER_FIELD=<Jira carry-over custom field ID>
JIRA_CURRENT_SPRINT_NAME=<exact current sprint name>

WORKDAY_TOKEN_URL=https://<workday-host>/ccx/oauth2/<tenant>/token
WORKDAY_REPORT_URL=https://<workday-host>/ccx/service/customreport2/<tenant>/<owner>/<report>?format=json
WORKDAY_CLIENT_ID=<OAuth client ID>
WORKDAY_CLIENT_SECRET=<secret>
```

For Jira Cloud API tokens, set `JIRA_EMAIL`. For OAuth bearer tokens, leave `JIRA_EMAIL` empty. When `JIRA_JQL` is blank, the provider loads the primary epic and its direct children. Jira estimates come from time tracking and are converted from seconds to hours. The skills, target-date, sprint, and carry-over fields are optional Jira custom field IDs. Configure the sprint field to return the sprint name and the carry-over field to return a boolean or a `Yes`/`No` value; carry-over is not inferred from sprint history. Jira descriptions and assignee display names are also included. Jira `Blocks` links become planner dependencies.

`PLANNING_WINDOW_START_DATE` and `PLANNING_WINDOW_END_DATE` must be configured together. `AGGREGATE` capacity can be used only for a target at the window end. A date earlier than the window end requires `DAILY` or `WEEKLY` allocations. If the window is missing or capacity is not date-granular enough, the pre-answer validator returns **not enough current data** instead of inventing availability.

Ask the bot **“Who is working on what?”**, **“Show open bugs”**, or **“What carried over from last sprint?”** to query these work details. The overview filters out completed items. In real-data mode, Jira issue keys are used as work-item IDs; issue-type and assignee data come from Jira, and sprint/carry-over details appear only when the corresponding custom fields are configured.

Ask **“What is our bandwidth?”** to get a current-sprint workload view. Set `JIRA_CURRENT_SPRINT_NAME` to the exact current sprint name and configure `JIRA_SPRINT_FIELD`; otherwise the bot will explain that it cannot scope the answer. This view totals remaining hours on open sprint items by assignee. It is not annual capacity and does not imply free hours: a true availability figure also needs sprint-level capacity/leave data.

Ask **“List tasks that are unassigned”** to list open, unassigned Jira work items, excluding epics and initiatives. The mock dataset includes an unassigned task for demonstration; real results depend on the Jira query and assignee fields.

The Jira assignee `accountId` must equal the Workday report's `employeeId` value so commitments and skill candidates join to the correct person. If your organization uses different identifiers, the next integration step is an approved identity crosswalk.

Do not pass either system's credentials to an LLM or hard-code them in TypeScript. For deployed environments, load secrets from Azure Key Vault or the platform's secret store.

After configuring `.env`, validate connectivity and identity matching without printing employee names or credentials:

```bash
npm run check:jira
npm run check:jira:details
npm run check:workday
npm run check:integrations
```

`check:jira` and `check:workday` validate each system independently. Use `check:jira:details` to inspect the normalized issue fields and dependencies returned to the planner; it does not print credentials. The complete integration check fails when the primary epic is absent or when Jira assignee IDs do not match Workday employee IDs.

---

# 15. Workday custom report contract

Create an OAuth-accessible Workday custom report with JSON output. Give its columns these aliases:

| Alias | Required | Meaning |
|---|---:|---|
| `employeeId` | yes | Jira assignee account ID or approved crosswalk ID |
| `employeeName` | yes | Display name |
| `teamId` | yes | Team used by `PLANNING_TEAM_ID` |
| `role` | no | Worker role/title |
| `capacityHours` | no | Capacity in the planning window; defaults to `WORKDAY_DEFAULT_CAPACITY_HOURS` |
| `unavailableHours` | no | Approved unavailable hours in the planning window |
| `committedHours` | no | Existing committed hours in the planning window |
| `skills` | no | Array of skill objects, or comma-separated `name|level|years` values |

Accepted skill levels are `BEGINNER`, `INTERMEDIATE`, `ADVANCED`, and `EXPERT`. The report response can be a JSON array or contain rows under `Report_Entry` or `data`.

For privacy, the planner should retrieve only the minimum data needed for delivery planning, such as:

- employee identifier
- team/organization
- role
- approved skills / experience indicators
- planning availability where authorized

Avoid exposing leave reasons, medical information, or unrelated HR attributes to the planning engine or LLM.

---

# 16. Enable Aha! feature enrichment

Aha! features can override the priority and target date of linked Jira work. Enable the provider with:

```env
AHA_ENABLED=true
AHA_BASE_URL=https://<your-company>.aha.io
AHA_API_TOKEN=<secret>
AHA_JIRA_INTEGRATION_FIELD=Jira Key
AHA_PRIORITY_CUSTOM_FIELD=strategic_priority
AHA_FEATURE_QUERY=
```

The provider loads `/api/v1/features`, follows pagination, and locates the Jira key in `integration_fields`. `AHA_JIRA_INTEGRATION_FIELD` can be the integration field's name or key. If it is omitted, the provider looks for a field named `key` and then for any value shaped like a Jira issue key.

`AHA_PRIORITY_CUSTOM_FIELD` is optional. When it is absent or empty, Jira priority is retained. Aha! feature due dates, or their release dates when no due date exists, become the linked Jira item's planning target date.

---

# 17. Adding Microsoft Graph calendar/availability later

The future Graph connector should supply planning availability rather than unnecessary personal calendar content.

Preferred normalized output:

```text
Employee X
Planning window: 1 Oct - 31 Oct
Available capacity: 96 h
Unavailable capacity: 24 h
```

The planner normally does not need meeting descriptions or leave reasons.

---

# 18. Intelligence, knowledge and channels

**Intelligence.** A LangGraph orchestrator (`packages/intelligence`) runs guard → route → tools → approval → compose → validate. The deterministic engine owns every number and date; models (Azure AI Foundry, managed identity when `LLM_API_KEY` is empty) only route ambiguous questions, extract what-if operations and reword answers, and every reworded answer passes the grounding gate. Prompt Shields (or the heuristic screen) check user input and retrieved documents. Write actions (Jira comments) need `FEATURE_WRITE_BACK=true` plus explicit human approval per action. With `LLM_ENABLED=false` everything works deterministically.

**Knowledge.** `FEATURE_KNOWLEDGE=true` indexes policies, ADRs and runbooks (repository Markdown, Confluence, SharePoint, Jira text) with hybrid search and per-document ACLs. Results are cited, non-authoritative context.

**Channels** — all use the same tool registry, RBAC (VIEWER, TEAM_LEAD, MANAGER, PROGRAM, ADMIN) and audit log:

| Channel                  | Start                                              | Notes                                                                                                                                       |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Teams bot                | `npm run dev`                                      | Adaptive Cards, approvals, feedback. App package: `apps/teams-bot/appPackage` (bot, dashboard tab, SSO, Microsoft 365 Copilot agent).      |
| Planning API             | `npm run start -w @planner/planning-api`           | `http://localhost:8090`, OpenAPI at `/openapi.json`. Entra ID JWT (`API_AUTH_MODE=entra`), ETags, `Idempotency-Key`, CSV/PowerPoint export. |
| Dashboard                | `npm run dev -w @planner/web`                      | `http://localhost:5173` (proxies `/v1` to the API). MSAL in the browser, Teams SSO inside the Teams tab.                                    |
| MCP server               | `npm run start -w @planner/mcp-server [-- --http]` | stdio for local clients; `--http` serves Streamable HTTP at `/mcp` (port 8091) for Copilot Studio, with Entra auth.                         |
| CLI                      | `npm run demo -w @planner/cli -- --help`           | Interactive, `--ask "<question>"`, `--list-tools`, `--tool <name> --input '<json>'` (read-only).                                            |
| Microsoft 365 Copilot    | Teams app package                                  | Declarative agent + API plugin over the planning API (`declarativeAgent.json`, `ai-plugin.json`, `openapi.json`).                            |

Containers: `docker compose --profile apps up --build` starts the API (8090), MCP server (8091), dashboard (8080), Teams bot (3978), sync worker (8081) and forecast service (8082).

Dashboard end-to-end tests: `npx playwright install chromium` once, then `npm run e2e -w @planner/web`.

## 18.1 Deploy to Azure

`infra/` (Bicep, validated in CI) provisions Container Apps in a VNet, private PostgreSQL 16 with pgvector and Entra-only sign-in, Redis, Service Bus (one subscription per worker topic), Storage (write-once `audit-export` container), Key Vault, Azure AI Foundry models with Content Safety, optional AI Search, API Management, Azure Bot (managed identity, no secret), Application Insights, and one managed identity per workload with least-privilege roles. No connection strings or keys are handed to the apps except the Redis URL, which lives in Key Vault.

1. Register the API/dashboard/Teams SSO app (Application Administrator): `sh infra/scripts/register-entra-app.sh capacity-planner https://<dashboard-host>`. Assign people or groups to the `Planner.*` app roles.
2. `azd auth login`, `azd env new dev`, `azd env set AZURE_API_APP_ID <client id>`, then `azd up`. Images build in Azure Container Registry, and the post-deploy hook runs the migration job.
3. Settings: `azd env set PLANNER_APP_SETTINGS_B64 <base64 of {"JIRA_BASE_URL":"…"}>` and `azd env set PLANNER_SECRET_SETTINGS_B64 <base64 of {"JIRA_API_TOKEN":"…"}>` (secrets go to Key Vault). Set `PLANNER_DATA_SOURCE=real` once the integrations are configured.
4. Teams: use the `BOT_ID` output as the bot id in `apps/teams-bot/appPackage/manifest.json`. The dashboard URL is `PLANNER_WEB_URL`.

**CD** (`.github/workflows/cd.yml`) promotes every commit that CI verified on `main` through the GitHub environments `dev` (OWASP ZAP baseline), `test` (k6 load test, `tests/load/planning-api.k6.js`) and `prod`. Configure required reviewers on `prod`. Each environment needs the variables `AZURE_CLIENT_ID` (a federated credential for `repo:<org>/<repo>:environment:<name>`), `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_ENV_NAME`, `AZURE_LOCATION` and `AZURE_API_APP_ID`, plus optional `PLANNER_APP_SETTINGS_B64` and the secret `PLANNER_SECRET_SETTINGS_B64`. The workflow identity needs Owner (or Contributor + Role Based Access Control Administrator) on the subscription. For the load test it also needs a `Planner.Viewer` app-role assignment, and `API_RATE_LIMIT_PER_MINUTE` must be raised in `test`. Database migrations run with the new image before the apps roll out.

**Operations**: traces, metrics (`planner.operation.duration`, `planner.events`, `planner.llm.tokens`) and logs go to Application Insights with secrets and personal data scrubbed. The sync worker exports each day's audit events to the immutable `audit-export` container.

## 18.2 Learning loop and proactive copilot

- **Forecast learning.** Each recomputed plan records a prediction: earliest date, typical (P50) and cautious (P85) dates, keyed by dataset and engine version. When all of an epic's linked work is done and every source is healthy, its completion date is recorded once. `GET /v1/teams/{team}/calibration` and the dashboard's Forecast page report average miss, bias and the observed share of forecasts that finished by their cautious date. These are past frequencies, never probabilities. The report says "insufficient history" until at least 10 forecasts can be checked.
- **Feedback analytics.** Thumbs up/down on Teams answers are audited. `GET /v1/teams/{team}/feedback?days=30` (managers) counts them and groups negative ratings by intent.
- **Proactive Teams messages.** New high-severity risks are sent at most once a week each. Every Monday from 08:00 UTC, the bot posts a weekly digest (dates, top risks, suggested actions, forecast accuracy, feedback) to the conversations that use it. The sync worker publishes `alerts.deliver` and `digest.deliver`, and the bot consumes the `teams-delivery` subscription.
- **Skill evidence** is refreshed from completed Jira work on every sync, and **write-back** still needs explicit approval per action.
- **Nightly evals** (`.github/workflows/evals.yml`) run the golden and scripted-model suites, plus live model comparisons when the `evals` GitHub environment sets `LLM_ENDPOINT`, `LLM_ROUTER_MODEL`, `LLM_SPECIALIST_MODEL` and optionally `EVAL_MODELS`. Reports are kept as workflow artifacts.

---

# 19. Suggested next implementation milestones

### Milestone 1 — Current package

- [x] Teams SDK shell
- [x] mock enterprise data
- [x] deterministic capacity engine
- [x] skill discovery
- [x] dependency risks
- [x] delivery health
- [x] recovery recommendations
- [x] CLI demo
- [x] tests

### Milestone 2 — Better Teams demo

- [ ] Adaptive Card delivery summary
- [ ] buttons: Why?, Capacity, Skill Match, Compare Plans
- [ ] scenario comparison service
- [ ] richer intent routing

### Milestone 3 — Jira

- [ ] Jira authentication/configuration
- [ ] Jira epic/story/task mapper
- [ ] dependency mapper
- [ ] delivery-history importer

### Milestone 4 — Workday / skill source

- [ ] employee mapper
- [ ] skill normalization
- [ ] skill confidence/source handling
- [ ] privacy filters

### Milestone 5 — Calendar / availability

- [ ] Microsoft Graph authentication
- [ ] working-day/holiday calculations
- [ ] authorized availability model

### Milestone 6 — Aha!

- [ ] initiative/domain epic/epic mapping
- [ ] priority/context import

### Milestone 7 — AI orchestration

- [x] deterministic pre-answer validation
- [x] manager-readable response renderer
- [x] optional provider abstraction
- [x] protected-fact grounding gate and safe fallback
- [ ] tool/function calling
- [ ] external Azure OpenAI provider implementation
- [ ] conversation state
- [ ] prompt-injection/data-access protections for external model calls

### Milestone 8 — Enterprise hardening

- [ ] Entra ID/RBAC
- [ ] audit logs
- [ ] Key Vault
- [ ] telemetry/Application Insights
- [ ] data retention/privacy controls
- [ ] read-only pilot configuration

---

# 20. Troubleshooting

## `npm install` fails

Check:

```bash
node --version
npm --version
```

Node should be version 20 or later. If your corporate network uses an npm proxy/Artifactory, configure npm to use your organization's registry.

## Teams server starts but Playground messages fail

Confirm `.env` contains:

```env
TEAMS_SKIP_AUTH=true
```

Restart `npm run dev` after editing `.env`.

## Teams real installation cannot reach the bot

Verify:

1. `TEAMS_SKIP_AUTH=false`
2. `npm run dev` is running
3. the HTTPS tunnel is running
4. the registered endpoint exactly matches:

```text
https://<tunnel-host>/api/messages
```

## `teams login` or app registration is blocked

Your company tenant may restrict Teams app development, bot registration, consent, or sideloading. Contact the Microsoft 365/Teams administrator for the required developer permissions.

---

# 21. Security rules for this project

1. Never commit `.env`.
2. Never paste production tokens into prompts or source files.
3. Never send Jira/Workday/Graph secrets to the LLM.
4. Keep the pilot read-only.
5. Use least-privilege API permissions.
6. Filter sensitive HR/calendar fields before they enter the planner.
7. Log tool decisions and planning inputs, but redact secrets and sensitive personal data.
8. Managers approve any future resource or schedule changes.

---

# 22. Useful demo conversation

Use this sequence for Crystal Ball:

```text
Manager: Can we deliver POFC Mobile by December 17, 2026?
```

Then show the date and capacity validation boundary:

```text
Manager: Can we deliver POFC Mobile by November 30?
Manager: When can we deliver the POFC app?
```

Then:

```text
Manager: Who has React Native experience?
Manager: Recommend the best recovery plan.
```

This demonstrates:

1. decision-first feasibility assessment,
2. explicit requested/configured date handling,
3. unambiguous, scoped capacity arithmetic,
4. safe “not enough data” behavior for unsupported dates or forecasts,
5. hidden skill discovery,
6. explainable resource/dependency recommendations,
7. human-controlled planning.

---

## Status

**Version:** 0.1.0  
**Mode:** Read-only mock-data MVP  
**Primary interface:** Microsoft Teams / Microsoft 365 Agents Playground  
**Real Jira / Aha! / Workday / Graph integrations:** Next phases
