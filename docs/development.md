# Development guide

## Toolchain

| Tool | Version / notes |
| --- | --- |
| Node.js | 20+ (CI and images use 20) |
| npm workspaces + Turborepo | `packages/*`, `apps/*`; `npm run build` = `turbo run build` |
| TypeScript | **5.9.3, one version for the whole repo** (root `devDependencies`). Don't add `typescript` to a workspace; `apps/web` uses the root compiler. VS Code is pinned to it via `.vscode/settings.json`. |
| Module system | ESM everywhere (`"type": "module"`), `module`/`moduleResolution` **NodeNext**. The dashboard uses Bundler resolution in its own tsconfig. |
| Vitest | 2.x; root `vitest.config.ts` includes `packages/*/test/**/*.test.ts` and `apps/*/test/**/*.test.{ts,tsx}` |
| ESLint | 10 flat config (`eslint.config.js`): `@eslint/js` recommended, typescript-eslint **strict**, Prettier. Browser globals for `apps/web`; k6 globals for `tests/load` |
| Prettier | 3; Markdown is excluded (`.prettierignore`) |
| esbuild | `scripts/build-app.mjs` bundles `@planner/*` sources into each app's `dist/` (third-party modules external) and builds `dist/instrumentation.js` |
| Python | 3.11+ for `apps/forecast-service` (`pip install -e '.[dev]'`, `pytest`) |

## Conventions

- **Imports**: relative imports end in `.js` (NodeNext), even for `.ts` sources. Use inline type imports (`import { foo, type Bar }`), which `consistent-type-imports` enforces.
- **No non-null assertions** (`!`) and no `any` in production code; validate instead.
- **Zod at boundaries**: config, connector payloads, tool inputs, API bodies and queries. Domain types are inferred from schemas.
- **Engine purity**: `@planner/planning` has no I/O, no `Date.now()` and no randomness without a seed. Dates are ISO `YYYY-MM-DD` strings in UTC.
- **Source-first packages**: each `package.json` `exports` points to `./src/index.ts`; no build step for packages.
- **Errors**: tools throw `ToolError(code, message)`. The engine throws `ScenarioError` for bad references. Connectors throw `HttpError` or `CircuitOpenError`. User-facing text never includes stack traces or secrets.
- **Logging**: use `log(level, message, fields)` from `@planner/platform` (structured, scrubbed, trace-correlated), not `console.log` in services.
- **Telemetry**: wrap meaningful operations in `traced(name, attributes, work)`. Keep metric attributes low-cardinality (no ids, names or free text).
- **Comments**: only what the code cannot say, in one short line.
- **Language in answers**: never "probability", "chance", "guaranteed" or productivity rankings. Say "not enough current data" when unsure.

## Recipes

### Add a planner tool

1. Register it in `createPlanningTools()` (`packages/intelligence/src/tools.ts`) with name, description, `access` (`READ`/`WRITE`), `scope`, a Zod `input`, an optional `rateLimitPerMinute`, and `execute(context, input)` calling the engine.
2. If the assistant should use it, route an intent to it in `specialists.ts` (and `intent.ts` for new phrasing).
3. It automatically appears in `/v1/tools`, MCP (if READ), `--list-tools` and the model's tool list.
4. Add a registry test, and a golden case if it changes answers.

### Add an API route

Add a `RouteSpec` to the `routes` array in `apps/planning-api/src/server.ts`: method, path, operationId, summary, tag, `team: true` for team routes, a `scope` if stricter than the tool's, Zod `query`/`body`, `idempotent` for safe retries, and a `handler` (usually `tool('<name>')`). OpenAPI updates itself. Add an `inject` test.

### Add a dashboard page

Create the component under `apps/web/src/pages`, using `useTeamQuery<T>('<resource>')` and `Loadable`. Lazy-load it in `App.tsx`'s `pages` array. Add a test in `apps/web/test/app.test.tsx` that renders it against the real API and runs `expectAccessible`.

### Add a database change

1. Add `packages/data/migrations/NNNN_name.up.sql` and `.down.sql`. Every team-scoped table gets `team_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` and the `team_isolation` policy (copy from 0002).
2. Access it only through `withTeam()`.
3. Keep it backward compatible (expand, then contract); the previous revision runs during rollout.
4. Add a Testcontainers assertion in `postgres.integration.test.ts`.

### Add a bus topic

Update `plannerTopics` and `plannerSubscriptions` (`packages/data/src/ports.ts`), the Service Bus subscriptions and filters plus any consumer role in `infra/resources.bicep`, and `infra/servicebus/config.json` (emulator). Make the consumer idempotent and release its claim on failure.

### Add a connector field

Map it in the connector (`packages/connectors/src/<system>.ts`) with Zod payload validation. Extend `schemas.ts` if the canonical model changes, add the setting to `config.ts` and `environment.example`, and document it in [configuration.md](configuration.md) and [integrations.md](integrations.md).

### Change engine behaviour

Run the golden evals. If demo numbers change on purpose, update fixtures, tests, [testing.md](testing.md#demo-truth) and [demo-script.md](demo-script.md), and bump `ENGINE_VERSION` in `packages/data/src/snapshots.ts` so cached plans are recomputed.

## Commands

| Task | Command |
| --- | --- |
| Verify gate | `npx prettier --write .; npm run lint; npx tsc -p tsconfig.json; npx vitest run; npm run eval; npm run build` |
| One package's tests | `npx vitest run packages/planning` |
| Dashboard typecheck and build | `npm run build -w @planner/web` |
| OpenAPI file | `npm run openapi -w @planner/planning-api` |
| Bicep (local) | `bicep build infra/main.bicep` (download the Bicep CLI if `az` is not installed) |

## Windows notes

- PowerShell: use single quotes around JSON arguments, and `;` to chain commands.
- Line endings: `.gitattributes` normalizes to LF (shell scripts must stay LF). Git's CRLF warnings on Windows are expected.
- Docker isn't required for development; Testcontainers tests skip without it.

## Handoff notes for AI assistants and new maintainers

- Read [architecture.md](architecture.md), this page and [roadmap.md](roadmap.md) first. Keep the **principles** in architecture.md intact.
- Keep golden evals at 21/21 and model evals at 14/14. Keep demo truth stable unless you change it deliberately.
- Commit once per coherent change after the verify gate. Do not push or force-push without the owner's approval.
- Prettier reformats TypeScript and JSON on the verify gate, so re-read a file before patching it again.
- The editor may show stale "has no exported member" errors after large edits; restart the TS server. `npx tsc -p tsconfig.json` is the source of truth.
- `infra/` changes must compile with Bicep (CI runs `az bicep build` and `lint`).
