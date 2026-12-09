# Documentation

All project documentation lives in this folder. The root [README](../README.md) is the short entry point; these pages hold the detail.

| I want to… | Read |
| --- | --- |
| Run it locally in a few minutes | [getting-started.md](getting-started.md) |
| Understand how the system is built | [architecture.md](architecture.md) |
| Understand the numbers: capacity, schedule, forecast, risk, verdicts | [planning-engine.md](planning-engine.md) |
| Understand the assistant, tools, models, guardrails and knowledge (RAG) | [intelligence.md](intelligence.md) |
| Look up storage, schema, messaging, caching and the learning store | [data-platform.md](data-platform.md) |
| Connect Jira, Workday, Aha!, Microsoft Graph, Confluence or SharePoint | [integrations.md](integrations.md) |
| Use Teams, Microsoft 365 Copilot, the API, MCP, the Planner UI or the CLI | [channels.md](channels.md) |
| Add/remove members, including cross-team capacity, and manage leave/planning inputs | [manager-controls.md](manager-controls.md) |
| Plan sprints with AI, simulate leave, publish to Jira, and share idle people across teams (Relay) | [relay.md](relay.md) |
| Review the application technology stack | [tech-stack.md](tech-stack.md) |
| Find a setting or feature flag | [configuration.md](configuration.md) |
| Deploy to Azure and set up continuous delivery | [deployment.md](deployment.md) |
| Operate it: telemetry, runbooks, troubleshooting | [operations.md](operations.md) |
| Test it: suites, evals, demo truth, verify gate | [testing.md](testing.md) |
| Review security, privacy and responsible AI | [security.md](security.md) |
| Change the code: conventions, recipes, handoff notes | [development.md](development.md) |
| Know why something is the way it is | [decisions.md](decisions.md) |
| Know what is done, what is unverified and what is next | [roadmap.md](roadmap.md) |
| Give the recorded demo | [demo-script.md](demo-script.md) |

## Reading order for newcomers

1. [getting-started.md](getting-started.md): run the CLI demo and see the answers.
2. [architecture.md](architecture.md): the big picture and the request flows.
3. [planning-engine.md](planning-engine.md): how every number is produced.
4. [intelligence.md](intelligence.md): how questions become tool calls and safe answers.
5. [development.md](development.md): conventions before your first change.

## Documentation conventions

- One topic per page; link instead of repeating. `environment.example` is the template for every setting, and [configuration.md](configuration.md) explains each one.
- Dates in examples use the demo snapshot (as of **2026-11-20**). Numbers quoted as "demo truth" are asserted by tests and golden evals; if you change the engine or fixtures, update [testing.md](testing.md) too.
- Diagrams are Mermaid and render on GitHub and in VS Code.
- `.github/modernize/assessment/engines/facts/architecture-diagram.md` is a historical assessment artifact from the original single-app version; [architecture.md](architecture.md) is current.
