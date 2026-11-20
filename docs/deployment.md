# Deployment (Azure) and continuous delivery

The platform deploys to Azure with **azd + Bicep** (`azure.yaml`, `infra/`). Images are built remotely in Azure Container Registry, so no local Docker is needed. Bicep is compiled and linted in CI. As of this writing it has **not yet been deployed to a live subscription**; see [roadmap.md](roadmap.md).

## What gets provisioned (`infra/resources.bicep`)

| Resource | Configuration |
| --- | --- |
| Resource group | `rg-<env>`, tagged `azd-env-name`, `stage` |
| Log Analytics + Application Insights | Workspace-based App Insights, **local auth disabled** (Entra ingestion); retention 30/90 days (dev/prod) |
| Virtual network | `10.40.0.0/16`: `apps` /23 (delegated to Container Apps), `postgres` /28 (delegated to Flexible Server) |
| Container Apps environment | Workload profiles (Consumption) in the VNet; zone-redundant in prod |
| Container apps | `ca-api` 8090 (external), `ca-mcp` 8091 (external, `--http`), `ca-bot` 3978 (external), `ca-worker` 8081 (external for webhooks, **1 replica**), `ca-forecast` 8080 (**internal**), `ca-web` 8080 (external) |
| Container Apps job | `job-migrate`: manual trigger, runs `node dist/migrate.js` with the planning-api image |
| Container Registry | Basic (Standard in prod), admin user disabled, pulls with managed identity |
| PostgreSQL Flexible Server 16 | **Private access only** (delegated subnet + private DNS zone), **Entra-only auth** (password auth disabled), pgvector allowlisted, database `planner`. Burstable B1ms (dev/test) or D2ds_v5 zone-redundant HA with geo-redundant backup (prod) |
| Azure Cache for Redis | TLS only (6380), Basic C0 or Standard C1. URL stored in Key Vault as `redis-url` |
| Service Bus (Standard) | `disableLocalAuth`; topic `planner-events` (duplicate detection 5 min, TTL 1 day); subscriptions `snapshot-recompute`, `alerts-evaluate`, `knowledge-ingest`, `teams-delivery`, each with a SQL filter on `sys.Label` |
| Storage | Shared keys disabled, no public blobs, TLS 1.2. Containers `plan-snapshots` and `audit-export` (**time-based immutability**: 30 days dev, 2555 days prod). Soft delete 14 days |
| Key Vault | RBAC, purge protection; secrets from `PLANNER_SECRET_SETTINGS_B64` plus `redis-url` |
| Azure AI Foundry (AIServices) | Local auth disabled; deployments in order router, specialist, embedding (defaults `gpt-4.1-mini`, `gpt-4.1`, `text-embedding-3-large`). The same endpoint serves Content Safety |
| Azure AI Search (optional) | `enableAiSearch`; Basic, local auth disabled |
| API Management (optional) | `enableApim`; BasicV2, API `planner` → planning-api. Policy: `validate-jwt` (Entra v2 issuer, audiences `<appId>` and `api://<appId>`), `rate-limit-by-key` 120/min and `quota-by-key` 20,000/day per token subject |
| Azure Bot | `msaAppType: UserAssignedMSI` with the bot identity; Teams channel enabled; endpoint `https://ca-bot…/api/messages` |

### Identities and roles (least privilege)

| Identity | Used by | Roles |
| --- | --- | --- |
| `id-api` | planning-api | AcrPull, Key Vault Secrets User, Monitoring Metrics Publisher, OpenAI User + Cognitive Services User, Storage Blob Data Contributor, PostgreSQL role (granted by the migration job) |
| `id-mcp` | mcp-server | AcrPull, Key Vault Secrets User, Metrics Publisher, AI roles, PostgreSQL role |
| `id-bot` | teams-bot and Azure Bot | As api, plus **Service Bus Data Receiver on `teams-delivery` only** |
| `id-worker` | sync-worker | As api, plus **Service Bus Data Sender and Receiver** on the namespace |
| `id-migrations` | migration job | AcrPull, Metrics Publisher, **PostgreSQL Entra administrator** |
| `id-edge` | web, forecast-service | AcrPull, Metrics Publisher |

The apps receive no keys or connection strings, except the Redis URL, which they read from Key Vault through their identity.

## First deployment

1. **Register the Entra app** (an Application Administrator runs this once per tenant or environment):

   ```bash
   sh infra/scripts/register-entra-app.sh capacity-planner https://<dashboard-host>
   # prints AZURE_API_APP_ID=<client id>
   ```

   The script creates or updates:
   - the app registration, with v2 access tokens (so Teams SSO and MSAL tokens share `aud = <client id>`);
   - the `access_as_user` scope and app roles `Planner.Admin/Program/Manager/TeamLead/Viewer`;
   - the SPA redirect URI and identifier URIs (`api://<id>`, plus `api://<dashboard-host>/<id>` for Teams SSO);
   - pre-authorization for the Teams desktop and web clients.

   Assign users or groups to roles under *Enterprise applications → Users and groups*.

2. **Provision and deploy**:

   ```bash
   azd auth login
   azd env new dev
   azd env set AZURE_API_APP_ID <client id>
   azd env set AZURE_STAGE dev            # dev | test | prod
   azd up                                 # provision + remote image builds + post-deploy migration job
   ```

   The first `azd provision` starts apps on a placeholder image with no probes. `azd deploy` pushes the real images, and the next provision adds health probes while keeping the running images (`SERVICE_<APP>_RESOURCE_EXISTS`).

3. **Teams app**: put the `BOT_ID` output, the API client id and the dashboard URL/domain into `apps/teams-bot/appPackage/manifest.json` placeholders, zip the folder, then upload it or publish it to your org catalog.

### Outputs

`AZURE_CONTAINER_REGISTRY_ENDPOINT`/`_NAME`, `AZURE_KEY_VAULT_NAME`, `MIGRATION_JOB_NAME`, `PLANNER_APP_NAMES` (`service=app,…`), `PLANNER_API_URL`, `PLANNER_WEB_URL`, `PLANNER_MCP_URL`, `PLANNER_GATEWAY_URL` (APIM, or the API when APIM is disabled), `BOT_ID`, `BOT_ENDPOINT`.

## Application settings

Apps get infrastructure settings from Bicep. Add your own (Jira, Workday, …) as **base64-encoded JSON**. Raw JSON would break azd's parameter substitution, so base64 is used:

```bash
azd env set PLANNER_APP_SETTINGS_B64 "$(printf '%s' '{"JIRA_BASE_URL":"https://contoso.atlassian.net","PLANNING_TEAM_ID":"phoenix"}' | base64 -w0)"
azd env set PLANNER_SECRET_SETTINGS_B64 "$(printf '%s' '{"JIRA_API_TOKEN":"…","WORKDAY_CLIENT_SECRET":"…"}' | base64 -w0)"
azd env set PLANNER_DATA_SOURCE real
azd provision
```

Each secret becomes a Key Vault secret (`JIRA_API_TOKEN` becomes `jira-api-token`), referenced by every app through its managed identity. Other switches: `PLANNER_LLM_ENABLED`, `PLANNER_PROACTIVE_ALERTS`, `PLANNER_ENABLE_APIM`, `PLANNER_ENABLE_AI_SEARCH`, `PLANNER_APIM_PUBLISHER_EMAIL`.

## Database migrations

`infra/scripts/migrate.sh` (and `migrate.ps1`, used by the azd `postdeploy` hook):

1. Points the migration job at an image: `MIGRATION_IMAGE`, or the running planning-api image.
2. Starts an execution and polls until `Succeeded` (15-minute limit). It fails on `Failed`, `Stopped` or `Degraded`.
3. Skips cleanly while the API still runs the placeholder image.

The job applies pending migrations, then grants `DATABASE_APP_ROLES` (the app identities) data access. **Write migrations to be backward compatible (expand, then contract)**, because the previous revision keeps running until the rollout finishes.

## Continuous integration and delivery

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | push to `main`, pull requests | Format check, lint, typecheck, tests (container tests run here), build, `npm audit`. Also: Bicep build and lint plus `shellcheck`; Python forecast service tests and image; Node images for every app; web image; Playwright E2E |
| `cd.yml` | CI success on `main`, or manual | `dev`, then `test`, then `prod`, each via `deploy.yml`, deploying the exact commit CI verified |
| `deploy.yml` | called by CD | OIDC login (`azure/login`, `azd auth login --federated-credential-provider github`), then `azd provision`. Next it builds the new planning-api image in ACR and runs migrations with it, then `azd deploy`. Smoke tests: `/v1/health`, `/healthz`, and a 401 without a token. Then k6 (`test`) or an OWASP ZAP baseline (`dev`) |
| `evals.yml` | nightly 02:30 UTC, or manual | Golden and model evals; live model comparison when the `evals` environment sets `LLM_ENDPOINT` |
| `codeql.yml`, `dependency-review.yml` | push / PR | Static analysis and dependency risk |

### GitHub setup

1. Create environments `dev`, `test`, `prod` (and optionally `evals`). Add **required reviewers** to `prod`.
2. Per environment, set the variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_ENV_NAME`, `AZURE_LOCATION`, `AZURE_API_APP_ID`. Optionally set `PLANNER_DATA_SOURCE` and `PLANNER_APP_SETTINGS_B64`, plus the secret `PLANNER_SECRET_SETTINGS_B64`.
3. Create an Entra app or user-assigned identity for the workflow. Add a **federated credential** with subject `repo:<org>/<repo>:environment:<env>` and grant it Owner, or Contributor + Role Based Access Control Administrator, on the subscription (Bicep creates role assignments). For the `test` load test, also give it a `Planner.Viewer` app-role assignment on the API app, and set `API_RATE_LIMIT_PER_MINUTE` high in that environment's app settings.

### Rollback

Container Apps use single-revision mode. To roll back:

- redeploy the previous commit through CD (`workflow_dispatch`), or
- run `az containerapp update -n <app> -g <rg> --image <previous image>`.

Database migrations are not rolled back automatically. `migrateDown()` exists for controlled use; prefer forward fixes.

## Sizing by stage

| | dev | test | prod |
| --- | --- | --- | --- |
| PostgreSQL | B1ms, 32 GB, 7-day backup | B1ms | D2ds_v5, 128 GB, zone-redundant HA, 35-day geo-redundant backup |
| Redis | Basic C0 | Basic C0 | Standard C1 |
| API replicas | 1–3 | 1–3 | 2–10 |
| Storage | LRS | LRS | ZRS |
| Audit immutability | 30 days | 30 days | 2555 days (about 7 years) |
| Bot SKU | F0 | F0 | S1 |
