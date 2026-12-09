# Relay planner

Relay is the main planning experience (served at `/`). It covers team sprint planning, an all-team Program Manager portfolio, and a cross-team **Capacity exchange**. The earlier single-team planner is still available at `/classic`.

The UI, features and screen flow follow the Relay prototype. The prototype was a reference only: here every number comes from a typed, tested engine on the server, changes are authorised and audited, and data sits behind replaceable connectors.

## Architecture

| Layer | Location | Responsibility |
| --- | --- | --- |
| Domain types | `packages/domain/src/relay.ts` | Workspace, stories, requirements, requests, proposals, loans. |
| Engine | `packages/planning/src/relay/` | Calendar and capacity, deterministic schedule (with the reason each story starts when it does), auto-allocation, leave simulation and recovery, review and approval rules, exchange matching and loans, story breakdown template. Pure functions: no clock, I/O or randomness. |
| Seed data | `packages/fixtures/src/relay.ts` | Sprints 43–45, holidays, five teams (Phoenix, Orion, Atlas, Nova, Vega) and open requests REQ-101..103. |
| Service and storage | `packages/data/src/relay-service.ts`, `relay-store.ts`, `migrations/0006_relay.*` | Access control, commands, views, name masking, optimistic concurrency. Memory or PostgreSQL store. |
| AI | `packages/intelligence/src/relay-ai.ts` | Model story breakdown (Azure AI Foundry when configured, validated, with template fallback) and a grounded assistant. |
| API | `apps/planning-api/src/relay-routes.ts` | `/v1/relay/*` routes (see `/openapi.json`). |
| UI | `apps/web/src/relay/` | React screens with the Relay look. |

### Access

Only `MANAGER` (own team) and `ADMIN` can change a plan or act on the exchange. `VIEWER` and `PROGRAM` are read-only; `PROGRAM` sees all teams. In local development the **Acting as** selector in the top bar sends `x-dev-user`, `x-dev-roles` and `x-dev-teams` headers; with Entra ID configured, roles come from the token.

The Program role opens **Engineering overview** rather than a default team. `GET /v1/relay/program/portfolio` builds one snapshot with effective capacity, scheduled hours, unreserved bandwidth, delivery health, blocked work, sprint gaps, skill balance and exchange signals for every accessible team. Every value is derived by the same scheduler used by the team screens. The scope selector can switch into any team for read-only drill-down; `view.canManage` controls every edit and approval affordance, and the server independently rejects Program mutations.

Every change is sent as a command with an idempotency key and the expected workspace version. A stale version returns **409** and the UI reloads.

### Jira and AI

- Publishing is the only write to Jira. It needs an approved plan and manager rights. The mock publisher is used by default.
- The story breakdown uses the configured model when an LLM is configured, otherwise the deterministic template. Model output is validated (estimates, skills, dependencies) and falls back to the template if it is invalid.
- The assistant answers only from engine results. It can propose a what-if, but a manager must apply every change.

### Capacity rules

Every Relay module (sprint planning, forecasts, scenarios, the Capacity exchange and the assistant) uses one calculation: `packages/planning/src/relay/capacity.ts`.

A person's hours on a date are:

- **0** before the planning date, on leave, on a day outside their working week, or on a public holiday of their location.
- Otherwise **hours per day × (1 − team reserve)**, rounded to the nearest half hour, minus any hours lent to another team that day.

| Setting | Default | Where it is set |
| --- | --- | --- |
| Working week | Mon–Fri | Team: Settings → Edit working time. Person: profile → Working days (part-time) |
| Hours per day | 8 | Team default; each person can override (half hours, 1–12) |
| Support reserve | 25% | Per team: Settings → Support reserve |
| Holiday calendar | Team location | Team default; each person can use another location |
| Leave | — | My team → People & availability (deducted automatically) |

The seed has illustrative calendars for India (Phoenix, Orion, Atlas), the United Kingdom (Nova, with the 28 Dec bank holiday) and the United States (Vega). In production these come from Workday. One Atlas engineer works part-time (Mon–Thu, 6h, which is 4.5 productive hours a day).

**Planning date.** Capacity is counted from the planning date. It follows the calendar: once today passes the stored date, every team plans from today, so days that have gone stop counting as available. Remaining story effort only changes when Jira reports progress.

For repeatable local demonstrations, set `DEMO_AS_OF_DATE=2026-12-10` with `DATA_SOURCE=mock`, `DATA_STORE=memory` and a non-production environment, then restart the planning API. The existing date-relative fixture and calendar are initialized at that date and the Relay clock stays fixed. No fixture definitions or scheduling rules are changed. Leave the setting unset for normal system-clock behavior. The 9 Dec runbook values are reference-snapshot assertions; rehearse the shifted dates and capacity before presenting. The equivalent five-working-day Priya leave example for 10 Dec is 10–16 Dec.

**Loans.** A loan at 50% or 100% takes that share of the lent engineer's own productive day on each date. On the lender's leave, holidays or days off, nothing is transferred that day. The hours the lender loses equal the hours the borrower gains, so total network capacity never changes. Before a match, a request's hours are estimated from the requesting team's working days and standard productive day.

Not included yet: adjusting estimates from historical productivity.

## Answers to the prototype doubts

1. **Manager cannot change the engineer in the AI allocation preview.** Fixed. Each story has an engineer list (only qualified people) and a start-sprint list; the forecast recalculates on every change. Edited rows are marked and are kept by later auto-allocations and recovery plans unless you choose to include them.
2. **"Try a what-if" redirected to the planning page.** Fixed. *Simulate* opens the what-if dialog wherever you are, and it works on committed Jira work even before new stories exist.
3. **Sprint goal showed 4 Aha! items while 3 were planned, and there was no place to choose the sprint per requirement.** The Sprint goal card now counts only the selected sprint: stories with work in it (Jira plus drafts) and the requirements those stories belong to, each with a help tip. The new **Sprint planning → Release roadmap** tab lets the manager set, per requirement, the earliest start sprint and the sprint it must finish in, and shows the hours per sprint and the forecast.
4. **16 stories vs 8.** AHA-101 has **8 stories** with **16 subtasks** (two per story). Subtask effort is part of the story estimate and is never counted twice; expand a story to see them.
5. **Forecast evidence was unclear.** The panel now has a "How to read this" note, help tips on every column, a requirement selector, and a **Why this start** column that names the constraint: a dependency, the owner's existing workload, a blocker, the requested sprint, or today's snapshot.
6. **Jira snapshot numbers.** Each number has a help tip. The snapshot counts only stories already in Jira for the selected sprint; drafts are shown separately as "+ N draft stories, not yet published".
7. **Capacity exchange KPIs.** Each KPI has a help tip: unreserved capacity is a signal, not lendable supply; unallocated members excludes teams whose plan is incomplete; "work missing sprint" is the demand side.
8. **Skill balance.** Green is spare hours of engineers with the skill, amber is hours requested by open requests, with a short/covered verdict. Skills overlap, so skill totals must not be added together.

### Other engine fixes made while porting

- Leave reduces capacity in every sprint it touches (not only the current one), and the impact is shown for every requirement.
- Recovery keeps manual allocations unless you ask to include them, and checks all requirements, not only AHA-101.
- A story spanning into a later sprint is a review warning, not instant carry-over.
- Loans can be returned early or extended; names from other teams stay masked until the lending manager approves.

## Walkthrough (happy path)

For the full 25-minute board presenter script with narration, reset steps, and expected values, see [demo-script.md](demo-script.md#board-demonstration-runbook-25-minutes-relay--all-7-capabilities).

Start the API (`LLM_ENABLED=false`, `DATA_SOURCE=mock`, `DATA_STORE=memory`) and web app, open `http://localhost:5173/`. To reset between runs, click **Settings → Reset demo data → Confirm reset** (or restart the API); to undo only leave, remove it in **My team → People & availability**.

1. **Program overview** (Acting as **Program manager**) — 5 teams, 29 engineers, 1371h capacity, 875h scheduled, read-only drill-down.
2. **Overview & Sprint progress** (Acting as **Alex Morgan · Phoenix manager**) — 288h remaining capacity, 120h scheduled, **Feasible**, Jira snapshot and carry-over.
3. **Sprint planning → Backlog** — select **AHA-101 · Offline forecast collaboration** and click **Generate stories with AI** (8 stories, 16 subtasks, 160h).
4. **Build sprint plan** — review/override the proposal and apply the draft allocation (do not publish yet).
5. **Delivery forecast** — AHA-101 forecast **8 Jan 2027** against the requested 12 Jan.
6. **Simulate change** — Priya Nair, 9–15 Dec (5 working days, −30h). Review the graphical **Original (8 Jan) / With leave (15 Jan, At risk) / Recovery (11 Jan, On track)** timeline.
7. Click **Apply leave only** and open **Overview** to show Delivery health flip to **At risk** (258h capacity), then re-plan AHA-101 (or apply recovery) to return to **11 Jan (On track)** and **Feasible**.
8. **Review plan → Approve plan**, then **Publish to mock Jira**; verify published stories in **Sprint progress**.

### Capacity exchange

- **Market overview** — capacity by team, idle engineers, demand signals, skill balance (switch to **Sprint 44** to show Nova's 84h gap and Orion's 4 unallocated engineers).
- **Direct loan (REQ-101)** — act as **Farah Siddiqui · Nova manager**, preview the Orion direct match (`OR-04`, 0 draft moves), request the loan, switch to **Rhea Malhotra · Orion manager** to approve, then switch back to Nova to activate.
- **Consolidation loan (REQ-103)** — act as **Imran Qureshi · Vega manager**, preview the Atlas consolidation match (`AT-04`, 8 safe draft moves, Atlas stays On track), request the loan, switch to **Karan Bhatia · Atlas manager** to approve, then switch back to Vega to activate.
- **Approvals & loans** — active loans can be returned early or extended.
