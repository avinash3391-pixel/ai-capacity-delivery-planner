# Getting started

Everything below runs on a laptop with **mock data**. No Jira, Workday, Azure, Docker or model credentials are needed until you choose to add them.

## Prerequisites

- **Node.js 20+** and npm (`node --version`). With a corporate npm proxy, configure your registry first.
- Git.
- Optional:
  - Microsoft 365 Agents Playground (`npm install -g @microsoft/m365agentsplayground`) for Teams-style testing.
  - Docker for local infrastructure and container tests.
  - Python 3.11+ for the forecast service.

## Install

```powershell
git clone <repository-url>
cd ai-capacity-delivery-planner
npm install
Copy-Item environment.example .env     # macOS/Linux: cp environment.example .env
```

The defaults use mock data, in-memory storage, dev API auth and no models. **Never commit `.env`.**

## 1. Ask the planner in the terminal (fastest)

```powershell
npm run demo
```

Try:

```text
Can we deliver POFC Mobile by December 17, 2026?
Can we deliver POFC Mobile by November 30?
When can we deliver the POFC app?
Show team capacity
Who has React Native experience?
Recommend the best recovery plan
What if we defer TASK-3?
Who is working on what?
What is our bandwidth for the current sprint?
Show open bugs
What carried over from last sprint?
List tasks that are unassigned
help
```

Expected highlights (see [testing.md](testing.md#demo-truth)): **485 h available** vs 301 h required; **12 h React Native short**; earliest completion **Dec 21**; Dec 17 is **AT RISK**, and recoverable by deferring TASK-3; Nov 30 is **NOT FEASIBLE**.

One-shot and tool modes:

```powershell
npm run demo -w @planner/cli -- --ask "When can we deliver?"
npm run demo -w @planner/cli -- --tool get_critical_path
npm run demo -w @planner/cli -- --list-tools
```

Other fixtures: `$env:MOCK_SCENARIO = 'enriched'` (or `not-feasible`, `degraded`, `red-team`) before `npm run demo`. In `enriched`, try "Who has Kubernetes expertise?" and "Who is on the team?".

## 2. Teams bot with Agents Playground

`.env` must contain `TEAMS_SKIP_AUTH=true`; this is for local use only.

```powershell
npm run dev                                                   # terminal 1: bot on http://localhost:3978
agentsplayground -e http://localhost:3978/api/messages -c emulator   # terminal 2
```

Open `http://localhost:56150` and send *Can we deliver POFC Mobile by December 17, 2026?*.

- `http://localhost:3978/` is the health check.
- `GET /api/messages` returning "Cannot GET" is expected; the endpoint only accepts POST.

## 3. Planning API and dashboard

```powershell
npm run dev -w @planner/planning-api    # http://localhost:8090  (OpenAPI: /openapi.json)
npm run dev -w @planner/web             # http://localhost:5173  (proxies /v1 to 8090)
```

Locally the API uses dev auth: no token, and the caller is `dev-user` with the `MANAGER` role. Try `curl http://localhost:8090/v1/teams/phoenix/assessment` or open the dashboard pages.

## 4. MCP server

```powershell
npm run start -w @planner/mcp-server         # stdio, for VS Code / Claude Desktop MCP config
npm run start:http -w @planner/mcp-server    # Streamable HTTP on http://localhost:8091/mcp
```

## Docker Compose

```powershell
docker compose up -d                          # PostgreSQL+pgvector, Redis, Azurite, Service Bus emulator
docker compose --profile apps up --build      # + api 8090, mcp 8091, web 8080, bot 3978, worker 8081, forecast 8082
```

To run the apps against local PostgreSQL, set the following in `.env`:

```text
DATA_STORE=postgres
DATABASE_URL=postgresql://planner:planner-local-only@localhost:5432/planner
```

Then apply migrations with `npm run migrate -w @planner/planning-api`.

## Real data

1. Fill in the Jira and Workday sections of `.env` and set `DATA_SOURCE=real`, `PLANNING_TEAM_ID`, `PLANNING_TEAM_NAME` and `PLANNING_EPIC_ID`. See [integrations.md](integrations.md).
2. Check each system without printing secrets or names: `npm run check:jira`, `npm run check:jira:details`, `npm run check:workday`, `npm run check:integrations`.
3. Optional: Aha!, Graph meeting load, knowledge sources and models; see [configuration.md](configuration.md).

## Verify your checkout

```powershell
npx prettier --write .; npm run lint; npx tsc -p tsconfig.json; npx vitest run; npm run eval; npm run build
```

Expected: lint and types clean; all tests pass (container tests are skipped without Docker); golden evals 21/21; model evals 14/14; build 6/6 tasks.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Port 3978, 8090 or 5173 in use | Stop the other process or change `PORT`, `API_PORT` or the Vite port. |
| Playground cannot connect | Server running? Same port as `PORT`? `TEAMS_SKIP_AUTH=true`? Restart after editing `.env`. |
| Startup fails with "Invalid configuration" | Read the listed issues; see [configuration.md](configuration.md#validation-rules-enforced-at-startup). |
| VS Code shows "has no exported member" for a `@planner/*` import but `npx tsc` passes | Stale editor TypeScript server. Run **TypeScript: Restart TS Server** and make sure **TypeScript: Select TypeScript Version** uses the workspace version (`.vscode/settings.json` pins it). |
| `npm` or `node` not recognized | Install Node.js 20+ and reopen the terminal. |
| Real Teams cannot reach the bot | Set `TEAMS_SKIP_AUTH=false`, use an HTTPS tunnel (Dev Tunnels or ngrok) to port 3978, and register the endpoint `https://<tunnel>/api/messages` (`teams app create … --env .env`). Tenant policies may block sideloading; ask your Teams admin. |
