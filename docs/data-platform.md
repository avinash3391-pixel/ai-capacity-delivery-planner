# Data platform

`@planner/data` defines **ports** (interfaces) with two families of adapters: in-memory (local mode and tests) and Azure (PostgreSQL, Redis, Service Bus, Blob Storage). `createDataPlatform(config)` starts from the memory platform and replaces each port independently when its setting is present. A partial setup (for example PostgreSQL without Service Bus) therefore still works.

## Ports and adapters

| Port | Purpose | Memory | Azure / production |
| --- | --- | --- | --- |
| `DatasetStore` | Idempotent dataset snapshots (by content hash) and the latest snapshot per team | `MemoryDatasetStore` | `PostgresDatasetStore` (`dataset_snapshots`) |
| `AuditLog` | Append-only audit events; `recent`, `between` | `MemoryAuditLog` | `PostgresAuditLog` (`audit_events`, update/delete blocked by trigger) |
| `ManagerLeaveStore` | Dated manager-reported leave, revisions, revoke and Workday reconciliation | `MemoryManagerLeaveStore` | `PostgresManagerLeaveStore` (`manager_leave_overrides`) |
| `ManagerMembershipStore` | Planner-only include/exclude decisions, including cross-team members | `MemoryManagerMembershipStore` | `PostgresManagerMembershipStore` (`manager_membership_overrides`) |
| `ManagerPlanningSettingsStore` | Editable planning dates, sprint, target and working pattern | `MemoryManagerPlanningSettingsStore` | `PostgresManagerPlanningSettingsStore` (`manager_planning_settings`) |
| `LearningStore` | Forecast predictions and observed delivery outcomes | `MemoryLearningStore` | `PostgresLearningStore` (`forecast_predictions`, `delivery_outcomes`) |
| `Outbox` | Transactional outbox for events | `MemoryOutbox` | `PostgresOutbox` (`outbox`) |
| `MessageBus` | Publish and subscribe on one topic | `MemoryMessageBus` | `ServiceBusMessageBus` (topic `planner-events`) |
| `Cache` | Plan cache, conversation list, Teams state | `MemoryCache` | `RedisCache` |
| `IdempotencyStore` | `claim` (set-if-absent with TTL) and `release` | `MemoryIdempotencyStore` | `RedisIdempotencyStore` (`SET NX EX`, `DEL`) |
| `RateLimiter` | Fixed-window limits per key | `MemoryRateLimiter` | `RedisRateLimiter` |
| `BlobStore` | `put`, `get`, `exists` | `MemoryBlobStore` | `AzureBlobStore` (managed identity or connection string) |

Settings: `DATA_STORE=postgres` + `DATABASE_URL` (+ `DATABASE_AUTH`), `REDIS_URL`, `SERVICEBUS_NAMESPACE` or `SERVICEBUS_CONNECTION_STRING`, and `BLOB_ACCOUNT_URL` or `BLOB_CONNECTION_STRING`. Prefer managed identity (namespace or account URL) over connection strings.

## PostgreSQL

- **Version and extensions**: PostgreSQL 16 with `vector` (pgvector). Azure allowlists `VECTOR` through `azure.extensions`.
- **Authentication**: `DATABASE_AUTH=password` (password inside `DATABASE_URL`) or `entra`. With `entra`, `createPostgresPool()` fetches a managed-identity access token (`https://ossrdbms-aad.database.windows.net/.default`) for each new connection; the URL contains only the user (the identity name).
- **Migrations**: `packages/data/migrations/NNNN_name.up.sql` and `.down.sql`, applied in order by `migrateUp()` (each in a transaction, tracked in `schema_migrations`) and reverted by `migrateDown()`. Bundled apps read them from `MIGRATIONS_DIR`; images copy them to `/srv/migrations`. In Azure the migration job runs `node dist/migrate.js`, then `grantAppRoles()` creates roles for the app identities (`DATABASE_APP_ROLES`) and grants data access only.
- **Row-level security**: every team-scoped table has `ENABLE` **and** `FORCE ROW LEVEL SECURITY`, with a `team_isolation` policy on `team_id = current_setting('app.team_id')`. Code reaches these tables only through `withTeam(pool, teamId, work)`, which sets `app.team_id` for the transaction.

### Tables

| Table | Used by | Purpose |
| --- | --- | --- |
| `teams` | datasets | Team registry (`ensureTeam`) |
| `dataset_snapshots` | `PostgresDatasetStore` | Normalized datasets, unique per team and content hash |
| `audit_events` | `PostgresAuditLog` | Append-only audit trail (trigger `audit_events_append_only`) |
| `outbox` | `PostgresOutbox` | Pending events with attempts and last error |
| `knowledge_documents`, `knowledge_chunks` | `PostgresKnowledgeIndex` | Documents with ACLs; chunks with `vector(1536)` embeddings and a generated `tsvector` |
| `work_item_embeddings` | `upsertWorkItemEmbedding`, `nearestWorkItems` | Similar-work search |
| `forecast_predictions` | `PostgresLearningStore` | One prediction per team, epic, dataset hash and engine version (migration 0002) |
| `delivery_outcomes` | `PostgresLearningStore` | First observed completion per team and epic (migration 0002) |
| `manager_leave_overrides` | `PostgresManagerLeaveStore` | Active/revoked/reconciled dated leave reported by a manager (migration 0003) |
| `manager_membership_overrides` | `PostgresManagerMembershipStore` | Current planner-only include/exclude decision per person and team (migration 0004) |
| `manager_planning_settings` | `PostgresManagerPlanningSettingsStore` | Editable planning window, target, sprint and work pattern (migration 0005) |
| `plan_snapshots`, `scenarios`, `recommendations`, `recommendation_outcomes`, `conversations`, `conversation_turns`, `feedback`, `eval_runs` | – | **Reserved, not used yet.** Plans are cached and stored in Blob; conversations live in the LangGraph checkpointer; feedback is audited. See [roadmap.md](roadmap.md). |

The LangGraph `PostgresSaver` creates its own checkpoint tables (`setup()`).

## Messaging

**Outbox pattern.** Producers record events in the outbox (PostgreSQL in Azure) right after the state change that caused them, instead of publishing directly. If the bus is down, nothing is lost. `dispatchOutbox()` publishes pending entries every 5 seconds and after each handled message, counting attempts and retrying failures. Consumers are idempotent, so a duplicate publish is harmless. (The dataset write and its outbox entry are separate statements today; a crash between them is repaired by the next reconcile, which re-detects the new hash.)

**One topic, routed by subject.** All events go to the Service Bus topic `planner-events`, with the event name as the message subject and the team id as an application property. `plannerSubscriptions` (in `ports.ts`) is the single routing table:

| Subscription | Topics | Consumer |
| --- | --- | --- |
| `snapshot-recompute` | `source.changed`, `snapshot.recompute` | sync worker |
| `alerts-evaluate` | `alerts.evaluate` | sync worker |
| `knowledge-ingest` | `knowledge.ingest` | sync worker |
| `teams-delivery` | `alerts.deliver`, `digest.deliver` | Teams bot |

In Azure each subscription has a SQL filter (`sys.Label IN (…)`) replacing the catch-all `$Default` rule. The Service Bus adapter and the memory bus also filter on the client (`subscriptionAccepts`), so the emulator and local mode behave the same. **When adding a topic, update `plannerTopics`/`plannerSubscriptions`, `infra/resources.bicep` and `infra/servicebus/config.json` together.**

**Delivery guarantees.** Delivery is at least once. The topic has duplicate detection (5-minute window on message id). Consumers claim `bus:<messageId>` in the idempotency store before processing and **release the claim if processing fails**, so the message is redelivered and dead-lettered after the subscription's max delivery count (10; 5 for knowledge). Processing errors are logged with the entity path.

| Topic | Producer | Payload |
| --- | --- | --- |
| `source.changed` | Jira webhook | source, event, issue key |
| `snapshot.recompute` | Dataset sync, when a new dataset is stored | dataset id and hash |
| `alerts.evaluate` | Worker after a recompute | `inputHash` |
| `knowledge.ingest` | Scheduler or operators | – |
| `alerts.deliver` | Worker (`AlertDelivery`) | epic id and alerts |
| `digest.deliver` | Worker (`WeeklyDigest`) | week, dates, risk index, top risks, actions, calibration, feedback |

## Snapshots and caching

- `datasetHash()` hashes the normalized dataset, ignoring key order and refresh timestamps, so identical data is stored once and does not trigger recomputation.
- `SyncingDatasetProvider` fetches live data, stores it, and enqueues `snapshot.recompute` only when the hash is new. `StorePlanningDatasetProvider` serves the latest stored snapshot.
- `PlanSnapshotService` caches plans by team, input hash and `ENGINE_VERSION` (currently `2.1.0`); bump the version when engine output changes. The worker also writes each new plan to Blob `plan-snapshots/<team>/<hash>.json`.
- `ManagerRosterDatasetProvider`, `ManagerLeaveDatasetProvider` and `ManagerPlanningDatasetProvider` overlay manager records after connector data is loaded. The API, Teams bot, sync worker and MCP server all use the same chain. Source systems remain unchanged; manager records are team-scoped and audited.

## Learning store

On every new plan the worker records a `ForecastPrediction`: as-of date, target, earliest completion, P50/P85 and health, keyed by `(team, epic, inputHash, engineVersion)`. When `observedEpicCompletion()` reports a finished epic, the worker records a `DeliveryOutcome` once and audits `delivery.completed`. `calibrationReport()` combines both; see [planning-engine.md](planning-engine.md#calibration-learning-loop).

## Audit

`AuditLog` records, among others: `tool.<name>` for write and leave tools (with input and approver), `assistant.feedback` (rating ±1, intent, thread), `plan.recomputed`, `alerts.evaluated` (count, sent), `delivery.completed` and approval decisions.

- `GET /v1/teams/{team}/audit` (managers and admins) shows recent events.
- `exportAuditDay()` writes one UTC day per team as JSON Lines to the `audit-export` container: `<team>/<yyyy-mm-dd>.jsonl`. The worker exports yesterday's events, checking hourly; a day file is never rewritten. In Azure the container has a time-based immutability (WORM) policy.
- `feedbackSummary()` aggregates feedback for the API and the weekly digest.

## Local infrastructure

`docker compose up -d` starts PostgreSQL 16 with pgvector (5432), Redis (6379), Azurite (10000–10002) and the Service Bus emulator (5672, configured from `infra/servicebus/config.json`). App containers use the `apps` profile; see [getting-started.md](getting-started.md#docker-compose). Testcontainers-based tests (`*.integration.test.ts`) start their own containers and are skipped when Docker is unavailable.
