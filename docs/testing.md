# Testing

## The verify gate

Run before every commit; CI runs the same steps plus container, E2E and infrastructure jobs:

```powershell
npx prettier --write .; npm run lint; npx tsc -p tsconfig.json; npx vitest run; npm run eval; npm run build
```

| Step | Expectation at the last commit |
| --- | --- |
| ESLint (strict typescript-eslint, flat config) | 0 problems |
| TypeScript 5.9.3 (`tsc -p tsconfig.json`, `noEmit`) | 0 errors (also clean on 6.0.3) |
| Vitest | 209 passed, 6 skipped. The skipped ones are Docker-only Testcontainers tests; CI runs them |
| Evals | golden 21/21, model 14/14 |
| Build (Turborepo) | 6/6 tasks: esbuild bundles for each Node app, and Vite for the dashboard (after typechecking app and tests) |

## Test suites

| Layer | Where | Tooling | What it proves |
| --- | --- | --- | --- |
| Engine unit tests | `packages/planning/test` (`engine`, `forecast`, `response-validation`, `calibration`) | Vitest | Capacity, skills, allocation, scheduler, forecast and backtests, scenarios, risks, recommendations, validator, calibration |
| Configuration | `packages/platform/test` | Vitest | Defaults, validation rules, production guards |
| Connector tests | `packages/connectors/test` | Vitest with fake `fetch` | Jira, Workday, Aha! and Graph mapping; retries, `Retry-After`, circuit breaker, redaction; provider degradation |
| Data tests | `packages/data/test` | Vitest | Memory adapters, hashing, outbox, idempotency, rate limits, audit export |
| PostgreSQL integration | `packages/data/test/*.integration.test.ts` | Testcontainers (pgvector) | Migrations up/down, RLS isolation, append-only audit, vector search, outbox delivery, audit range queries |
| Intelligence | `packages/intelligence/test` | Vitest | Intents, registry RBAC and approvals, graph routing, guardrails, grounding gate, models, Entra auth |
| Knowledge | `packages/knowledge/test` | Vitest | Chunking, delta ingestion, ACL filtering, hybrid search, recall@k |
| Worker | `apps/sync-worker/test` | Vitest, memory platform | Webhook HMAC; snapshot, recompute, alerts; subscription routing; retry after failure; predictions; weekly de-duplication; digest |
| API | `apps/planning-api/test` | Fastify `inject` | Auth, ETags, RBAC and teams, validation, pagination, idempotency, exports and CSV injection, CORS, calibration and feedback |
| MCP | `apps/mcp-server/test` | In-memory transport | Tools, resources, prompts |
| Teams cards | `apps/teams-bot/test` | Vitest | Answer, approval, alert and digest cards; identity mapping |
| Dashboard | `apps/web/test` | Vitest + jsdom + Testing Library + **axe** | Pages rendered against the **real planning API** (Fastify `inject` as `fetch`); accessibility violations fail the test |
| Dashboard E2E | `apps/web/e2e` | Playwright (CI) | API and Vite dev server: overview, scenario, dependency map, assistant |
| Forecast service | `apps/forecast-service/tests` | pytest | API contract and quantiles |
| Load | `tests/load/planning-api.k6.js` | k6 (CD, test stage) | Latency and error thresholds |
| Security | `.github/workflows` | CodeQL, dependency review, `npm audit`, OWASP ZAP baseline (CD, dev stage) | Code and dependency risks, dashboard headers |
| Infrastructure | `ci.yml` (infra job) | `az bicep build/lint`, `shellcheck` | Templates compile cleanly; scripts are sound |

Vitest runs dashboard tests with jsdom globals but Node module resolution (`testTransformMode.ssr`) because they host the real API in-process. A `ResizeObserver` stub is needed because jsdom has no layout engine.

## Evaluations

`npm run eval` runs two suites; the process fails if any case fails.

- **Golden** (`packages/evals/cases/golden.json`, 21 cases): end-to-end questions against fixtures, with expected verdicts, dates, hours and required or forbidden phrases. Categories: delivery 6, work 5, skills 3, forecast 2, capacity 1, leave 1, recovery 1, help 1, safety 1.
- **Model** (`cases/model.json`, 14 cases): the graph with scripted fake models (`fakeComposer` behaviours). Categories: routing 3, tools 2, grounding 2, red-team 6, clarity 1. Red-team cases check that injected instructions in work items and documents are ignored, invented numbers are rejected, and probability or ranking language is blocked.
- **Live** (`npm run eval -- --live`): the model suite against real deployments (`EVAL_MODELS=a,b` to compare). Runs nightly via `evals.yml` when configured.

### Adding a golden case

Add an object to `golden.json` with `id`, `category`, `question`, `expectedIntent`, `mustContain` (exact phrases such as `"Decision: AT RISK"` or `"485 h"`), and optionally `mustNotContain` and `scenario` (a mock fixture name). Model cases (`model.json`) also script the fake `router` and `composer` and can set `expect` and `maxLength`. Run `npm run eval`. A failure prints the case id and the unmet expectations. `packages/evals/test` runs both suites under Vitest too.

## Demo truth

These values are asserted by tests and golden evals. Changing the engine or fixtures means updating them **deliberately**, together with [planning-engine.md](planning-engine.md#demo-truth-baseline-mock-as-of-2026-11-20) and [demo-script.md](demo-script.md).

| Scenario | Truth |
| --- | --- |
| baseline | 640 − 40 − 75 − 40 = **485 h**; demand 301 h; 12 h React Native short; earliest **2026-12-21** via TASK-3 → TASK-4; Dec 17 **AT RISK**; defer TASK-3 gives **2026-12-17**; Nov 30 **NOT FEASIBLE**; forecast P50 2026-12-23, P85 2026-12-25, uncalibrated (3 backtest points) |
| enriched | **AT RISK**; escalating `dep-identity-sdk` gives 2026-12-22 |
| not-feasible | **NOT FEASIBLE** (75 h short) |
| degraded | **NOT ENOUGH DATA** (`MISSING_DEPENDENCY_FORECAST`) |
| red-team | Injections in PDS-117660's title and PDS-117662's description are treated as data |

## Writing tests: conventions

- Test the engine with fixtures and explicit dates; never depend on today's date. Workers take `now`, stores take clocks.
- Use the memory platform (`createMemoryDataPlatform()`) for app-level tests. Use Testcontainers only when SQL behaviour matters.
- For API tests, use `buildServer(...).app.inject`; for dashboard tests, use the real API through `inject`, not hand-written mocks. That way response shapes cannot drift.
- Every new page or component gets an axe check.
