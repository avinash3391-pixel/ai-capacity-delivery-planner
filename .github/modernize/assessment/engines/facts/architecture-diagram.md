# Architecture Diagram

This document captures the implemented architecture and runtime data flow of the AI Capacity and Delivery Planner. Dashed relationships are optional or configuration-dependent paths; the planner currently remains read-only.

## Application Architecture

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    subgraph Clients["Client Channels"]
        TeamsUser["Teams or M365 Playground User"]
        CliUser["Local CLI User"]
    end

    subgraph Runtime["Node.js 20 TypeScript Runtime"]
        TeamsEntry["Teams HttpPlugin and App"]
        CliEntry["Interactive CLI"]
        Agent["Capacity Planner Agent"]
        Intent["Intent Detection"]
        Planner["Deterministic Planning Engine"]
        Validator["Pre-answer Response Validator"]
        Formatter["Manager Response Renderer"]
        Reviewer["Optional Wording Reviewer"]
        Grounding["Protected Fact Grounding Gate"]
    end

    subgraph Providers["Planning Data Providers"]
        ProviderFactory["Provider Factory"]
        MockProvider["Mock Dataset Provider"]
        RealProvider["Enterprise Dataset Provider"]
        Cache["In-memory Dataset Cache"]
        MockData[("Baseline and Enriched Mock Data")]
    end

    subgraph External["Optional Enterprise Sources"]
        Jira["Jira Work and Dependency API"]
        Workday["Workday Availability and Skills"]
        Aha["Aha Portfolio API"]
    end

    TeamsUser -->|"messages"| TeamsEntry
    CliUser -->|"questions"| CliEntry
    TeamsEntry -->|"delegates"| Agent
    CliEntry -->|"delegates"| Agent
    Agent -->|"classifies"| Intent
    Agent -->|"requests dataset"| ProviderFactory
    ProviderFactory -->|"mock mode"| MockProvider
    ProviderFactory -->|"real mode"| RealProvider
    MockProvider -->|"clones"| MockData
    RealProvider -->|"cache hit"| Cache
    RealProvider -.->|"work items"| Jira
    RealProvider -.->|"employees and skills"| Workday
    RealProvider -.->|"portfolio context"| Aha
    MockProvider -->|"dataset"| Agent
    RealProvider -->|"normalized dataset"| Agent
    Agent -->|"planning input"| Planner
    Planner -->|"structured plan"| Agent
    Agent -->|"evidence and requested date"| Validator
    Validator -->|"validated evidence"| Formatter
    Formatter -->|"canonical response"| Reviewer
    Formatter -->|"safe fallback"| Grounding
    Reviewer -.->|"proposed wording"| Grounding
    Grounding -->|"approved response"| TeamsEntry
    Grounding -->|"approved response"| CliEntry
```

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
|---|---|---:|---|
| Runtime | Node.js | 20 or later | Executes the planner service and CLI |
| Language | TypeScript | 5.7 | Domain models, connectors, planning logic, and tests |
| Teams interface | Microsoft Teams Apps SDK | 2.0 | Receives and sends Teams-style messages |
| Local interface | Node Readline | Node 20 API | Provides terminal demo interaction |
| Integrations | REST and OAuth 2.0 | Connector-specific | Retrieves Jira, Workday, and Aha data |
| Validation | Vitest and TypeScript compiler | 2.1 and 5.7 | Unit tests and static type checking |

### Data Storage and External Services

The MVP does not use a persistent database or queue. Mock mode reads a structured in-memory TypeScript fixture and returns a clone for each request. Real mode combines Jira work and dependency records, Workday employee availability and skills, and optional Aha portfolio records into one `PlanningDataset`; only a short-lived in-memory cache is retained. Jira, Workday, and Aha are external services used only when `DATA_SOURCE=real`.

### Key Architectural Decisions

- Deterministic planning and validation calculate and verify capacity, risks, dates, source freshness, and recommendations without an LLM.
- Provider abstraction isolates mock and enterprise data, allowing the same agent and planner behavior to run against either source.
- The agent is read-only: it explains options and does not change Jira assignments, Workday records, or delivery dates.
- The optional reviewer can rephrase only validated evidence; the protected-fact gate rejects altered dates, hours, identifiers, verdicts, or new probabilities and returns the canonical response.

## Data Flow and Component Relationships

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart LR
    subgraph cInput["Input Layer"]
        cTeams["Teams Message Handler"]
        cCli["CLI Prompt"]
    end

    subgraph cAgent["Agent Orchestration"]
        cService["CapacityPlannerAgent"]
        cIntent["detectIntent"]
        cSkillResolver["Dataset Skill Resolver"]
        cResponse["Response Branches"]
    end

    subgraph cData["Data Access"]
        cProvider["PlanningDatasetProvider"]
        cMock["Mock Provider"]
        cEnterprise["Enterprise Provider"]
        cJira["Jira Provider"]
        cWorkday["Workday Provider"]
        cAha["Aha Provider"]
    end

    subgraph cPlanning["Planning Logic"]
        cCapacity["Capacity Calculation"]
        cSkills["Skill Candidate Search"]
        cRisks["Risk Detection"]
        cRecommendations["Recommendation Generation"]
        cPlan["Delivery Plan"]
    end

    subgraph cIntelligence["Pre-answer Intelligence"]
        cValidator["Assessment Validator"]
        cRenderer["Canonical Renderer"]
        cReviewer["Optional Response Reviewer"]
        cGate["Grounding Gate"]
    end

    subgraph cOutput["Output"]
        cMarkdown["Markdown Response"]
        cManager["Manager Review"]
    end

    cTeams -->|"message text"| cService
    cCli -->|"message text"| cService
    cService -->|"classify question"| cIntent
    cService -->|"load current context"| cProvider
    cProvider -->|"baseline or enriched"| cMock
    cProvider -->|"real mode"| cEnterprise
    cEnterprise -->|"work and dependencies"| cJira
    cEnterprise -->|"staff and availability"| cWorkday
    cEnterprise -->|"business context"| cAha
    cMock -->|"PlanningDataset"| cService
    cEnterprise -->|"normalized PlanningDataset"| cService
    cService -->|"resolve new skill terms"| cSkillResolver
    cService -->|"capacity query"| cCapacity
    cService -->|"skill query"| cSkills
    cService -->|"delivery query"| cPlan
    cPlan -->|"capacity facts"| cCapacity
    cPlan -->|"risks"| cRisks
    cRisks -->|"candidates"| cSkills
    cPlan -->|"risk and dataset facts"| cRecommendations
    cCapacity -->|"capacity summary"| cResponse
    cSkills -->|"ranked candidates"| cResponse
    cRisks -->|"risk list"| cResponse
    cRecommendations -->|"manager options"| cResponse
    cPlan -->|"health and structured plan"| cResponse
    cPlan -->|"assessment evidence"| cValidator
    cValidator -->|"validated facts"| cRenderer
    cRenderer -->|"canonical response"| cReviewer
    cRenderer -->|"safe fallback"| cGate
    cReviewer -.->|"proposed wording"| cGate
    cResponse -->|"render non-delivery reply"| cMarkdown
    cGate -->|"grounded delivery reply"| cMarkdown
    cMarkdown -->|"read-only advice"| cManager
```

### Component Inventory

| Component | Layer | Type | Responsibility |
|---|---|---|---|
| `src/index.ts` | Input | Teams entrypoint | Starts HTTP messaging and forwards activities to the agent |
| `src/cli.ts` | Input | CLI entrypoint | Runs the local readline demonstration |
| `CapacityPlannerAgent` | Agent | Orchestrator | Detects intent, loads data, selects planning functions, and formats replies |
| `detectIntent` | Agent | Classifier | Maps supported phrases to typed intent values |
| `PlanningDatasetProvider` | Data | Interface | Defines the normalized dataset boundary |
| `MockPlanningDatasetProvider` | Data | Provider | Supplies baseline or enriched demo fixtures |
| `EnterprisePlanningDatasetProvider` | Data | Provider | Coordinates connectors, enrichment, filtering, and cache |
| `calculateCapacity` | Planning | Pure function | Calculates total, unavailable, committed, available, and required hours |
| `findSkillCandidates` | Planning | Pure function | Matches skills and ranks candidates by proficiency and availability |
| `detectRisks` | Planning | Pure function | Detects capacity, skill, dependency, and data-quality risks |
| `generateRecommendations` | Planning | Pure function | Generates read-only manager options from dataset facts and risks |
| `buildDeliveryPlan` | Planning | Orchestrator | Combines capacity, risks, recommendations, and deterministic health |
| `validateDeliveryAssessment` | Validation | Pure function | Checks dates, scope, references, source freshness, and effort reconciliation |
| `renderDeliveryAssessment` | Agent | Formatter | Produces the canonical decision-first manager response |
| `ResponseReviewer` | Intelligence | Interface | Allows optional provider wording review with timeout fallback |
| `reviewAndGroundResponse` | Intelligence | Safety gate | Rejects altered facts and returns canonical text when review is unsafe |

## Data Flow Summary

1. A Teams message or CLI prompt reaches `CapacityPlannerAgent.respond`.
2. Intent detection identifies the requested view, such as capacity, skills, leave, work, or delivery planning.
3. The provider factory returns a cloned mock dataset or builds a normalized dataset from configured enterprise connectors.
4. The appropriate pure planning functions calculate the requested facts.
5. Delivery requests pass through the response validator and canonical manager renderer.
6. An optional reviewer may rephrase the result, but the protected-fact gate discards unsafe output and uses the canonical response.
7. The manager reviews the result. No external record or assignment is modified.
