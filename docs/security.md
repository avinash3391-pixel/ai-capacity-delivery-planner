# Security, privacy and responsible AI

## Threat model (summary)

| Asset | Threats | Main controls |
| --- | --- | --- |
| Team plans, work items, skills, availability | Cross-team access, over-broad roles | Entra app roles → scopes in one registry; team checks on every call; PostgreSQL **forced** RLS per team |
| HR-adjacent data (leave, skills, meeting load) | Unnecessary exposure, profiling | Leave is dates-only behind `leave:read`; meeting load is a single team average; no productivity rankings (output policy); minimal Workday fields |
| Source credentials | Leakage via logs, models, images | Key Vault + managed identities; redaction in errors, logs and telemetry; never sent to models; no secrets in images |
| Assistant | Prompt injection (user, work items, documents), fabricated numbers, overconfident claims | Prompt shields, spotlighting, deterministic tools, grounding gate, output policy, deterministic fallback, approvals for writes |
| Write-back to Jira | Unintended changes | Feature flag, per-action human approval, audit, write tools never exposed over MCP or the CLI |
| APIs | Token misuse, abuse, injection | JWT validation, per-caller rate limits (plus APIM quota), Zod validation, body limits, CSV-injection neutralisation, CORS allowlist |
| Audit trail | Tampering | Append-only table (trigger), daily export to WORM storage |

## Authentication

- **Entra ID** for every shared environment.
  - The API and MCP validate signature (tenant JWKS), issuer (v2 `login.microsoftonline.com/<tenant>/v2.0` or v1 `sts.windows.net/<tenant>/`), audience (`<client id>` or `api://<client id>`) and expiry.
  - The app registration issues v2 tokens.
  - Teams tab SSO (pre-authorized Teams clients) and MSAL in the browser produce the same audience.
- **Dev auth** (`x-dev-user` / `x-dev-roles`) is for local use only, and configuration **refuses it when `NODE_ENV=production`**.
- **Teams bot**: Bot Framework authentication with the bot's **user-assigned managed identity** (no client secret). `TEAMS_SKIP_AUTH=true` is for the local Playground only.
- **Service-to-service**: managed identities for PostgreSQL (Entra-only, password auth disabled), Service Bus and Storage (local or shared-key auth disabled), Key Vault, Azure AI Foundry and Content Safety (local auth disabled) and Application Insights (local auth disabled).

## Authorization

- Roles to scopes: `VIEWER` (read); `TEAM_LEAD` and `PROGRAM` (read, plan); `MANAGER` and `ADMIN` (read, plan, leave, write). `PROGRAM` and `ADMIN` span all teams. A token without roles is `VIEWER`. Details: [intelligence.md](intelligence.md#roles-and-scopes).
- The tool registry is the single enforcement point. API routes, the assistant, MCP and the CLI all call it with the caller's principal.
- Approvals and audit reads need `team:write`. Write tools need `FEATURE_WRITE_BACK` **and** an approval tied to the request.
- Planner-only manager edits from chat, Teams cards or Copilot (roster, leave not yet in Workday, planning inputs) need `team:write`, are validated by the shared `ManagerEditService`, audited with the channel, and never touch Jira or Workday. Undo tokens are random, single-use, team-scoped, expire after 24 hours and are refused when the record changed later. Copilot asks the user to confirm every edit call.
- Database: application identities receive only `SELECT/INSERT/UPDATE/DELETE` on tables and sequences (`grantAppRoles`). The migration identity owns the schema. RLS is `FORCE`d, so even owners are filtered by `app.team_id`.

## Secrets

- Production secrets live only in Key Vault. Apps reference them through their managed identity; azd receives them as `PLANNER_SECRET_SETTINGS_B64` (a GitHub *secret* in CD).
- `.env` is git-ignored and Docker-ignored. `environment.example` contains no values.
- Connector errors are redacted (`redact`); logs and spans are scrubbed (`scrub`, `scrubUrl`): tokens, JWTs, passwords, emails and query strings.

## Network and transport

- PostgreSQL has no public endpoint (VNet delegated subnet, private DNS). Redis is TLS-only (6380). Every service uses TLS 1.2+.
- The forecast service has internal ingress only.
- Dashboard nginx: strict CSP (`script-src 'self'`, connections only to self and Entra), frame-ancestors limited to Teams, Office and Microsoft 365 hosts, HSTS, `nosniff`, `no-referrer`, a restrictive Permissions-Policy, and `server_tokens off`.
- API responses: `nosniff`, `no-store`, `no-referrer`; CORS limited to `API_ALLOWED_ORIGINS`.
- Containers run as non-root (`node` user, unprivileged nginx) and have health checks.

## Responsible AI

- **Deterministic numbers**: models never calculate. The grounding gate rejects rewording that adds or removes protected facts (dates, hours, ids, verdicts), adds percentages or claims certainty. Any failure returns the canonical answer.
- **No probabilities**: ranges are labelled; the risk index is "not a probability"; calibration shows observed frequencies only. The output policy blocks "% chance" and "guaranteed" language.
- **No people ranking**: the output policy blocks productivity rankings. Skill search explains its reasons and leaves the decision to the manager.
- **Injection defences**:
  - Prompt shields on user input (Azure Content Safety, with a heuristic fallback) and on documents before indexing.
  - Spotlighting of untrusted text before it reaches a model.
  - Red-team fixtures and evals covering injection in work items and documents.
- **Privacy toward models**: names and emails are pseudonymized before model calls and restored afterwards. Prompts and completions are not logged.
- **Human control**: recommendations are suggestions. Every write is a proposal that a manager approves in Teams or the API, and it is audited.
- **Transparency**: answers show the capacity equation, dates, evidence ("Why?") and data freshness. Missing data produces "not enough current data" instead of a guess.

## Audit

Write-tool calls (with input and approver), leave lookups, feedback, plan recomputes, alert evaluations and completions are audited. Audit events cannot be updated or deleted (trigger) and are exported daily to immutable storage. See [data-platform.md](data-platform.md#audit).

## Supply chain and code security

- CodeQL, dependency review on PRs, and `npm audit --omit=dev --audit-level=high` in CI.
- Lockfile-pinned dependencies (`npm ci`); one TypeScript version for the whole workspace.
- OWASP ZAP baseline against the dev dashboard on every CD run.

## OWASP Top 10 mapping (abridged)

| Risk | Mitigation |
| --- | --- |
| A01 Broken access control | Registry RBAC, team checks, forced RLS, approvals, APIM JWT validation |
| A02 Cryptographic failures | TLS everywhere, managed identities, Key Vault, no secrets in code or images |
| A03 Injection | Parameterized SQL; Zod validation; CSV formula neutralisation; prompt-injection defences; identity names validated before use in `GRANT` |
| A04 Insecure design | Deterministic engine, read-only default, human approval, threat model above |
| A05 Security misconfiguration | Startup config validation (dev auth refused in production), local auth disabled on Azure services, CSP and headers |
| A06 Vulnerable components | CodeQL, dependency review, npm audit |
| A07 Identification and authentication failures | Entra ID JWT validation (issuer, audience, expiry, signature) |
| A08 Software and data integrity failures | CI-verified commit promoted by CD, lockfiles, immutable audit export |
| A09 Logging and monitoring failures | Structured, scrubbed logs and traces; audit trail |
| A10 SSRF | Connector base URLs from configuration only; external MCP servers allowlisted with per-server tool allowlists |

## Reporting a vulnerability

Report privately to the maintainers (do not open a public issue). Include steps to reproduce and the affected component.
# Multi-team access

The Relay backend is authoritative for team permissions; UI role switches and disabled buttons are presentation only. `RelayService.requireManage()` checks every command, and loan activation, donor approval, cancellation and extension independently verify the caller against the relevant team. The portfolio and program-assistant routes require `PROGRAM` or `ADMIN`; a Program role receives wildcard **read** access but no management authority. `/v1/me` drives the production web scope so the browser cannot turn a team-scoped token into a program portfolio.

For Entra ID, app roles authorize organization-wide `ADMIN` and `PROGRAM` access. A `MANAGER` or `VIEWER` receives only the configured home team unless token group claims map to additional teams. Configure:

```dotenv
ENTRA_GROUP_TEAM_MAP={"group-object-id-a":["phoenix"],"group-object-id-b":["orion","phoenix"]}
```

Malformed team IDs are discarded, memberships are deduplicated, and an unmapped manager never receives `*`. Production refuses the development authenticator (`API_AUTH_MODE=dev`) before startup.
