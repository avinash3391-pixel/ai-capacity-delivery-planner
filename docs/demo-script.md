# AI Capacity & Delivery Planner Demo

Target duration: 3 minutes 30 seconds, leaving 30 seconds for transitions and app response time. Keep the finished recording under 4 minutes.

The spoken numbers below match the engine's current output for the `baseline` fixture (see [testing.md](testing.md#demo-truth)). Re-check them with `npm run demo -w @planner/cli -- --ask "<prompt>"` after any engine or fixture change.

## Before Recording

1. Create `.env` from `environment.example` if it does not exist.
2. If the app is already running at `http://localhost:3978`, leave it running. Otherwise, start it in the first terminal:

```powershell
npm run dev
```

3. In a second terminal, start the Agents Playground:

```powershell
npx @microsoft/m365agentsplayground -e http://localhost:3978/api/messages -c emulator
```

4. Open `http://localhost:56150` and select **Personal Chat**. Confirm the app responds before recording.
5. Keep the slide deck and Playground ready to switch between. Do not show `.env`, credentials, or real employee data.

The live demo uses a fixed illustrative snapshot as of November 20, 2026 and deterministic planning and validation logic. It does not use live Workday employee data or produce delivery probabilities. Models are optional (`LLM_ENABLED=false` for the recording), and every reworded answer would pass the grounding gate anyway. The deck's architecture, ROI metrics and slide 7 scenario are illustrative or proposed, not production results. Do not run the credential-dependent Jira check in this short recording.

Optional extra footage: the web dashboard (`npm run dev -w @planner/planning-api` and `npm run dev -w @planner/web`, then `http://localhost:5173`) shows the same decision, the dependency graph and the scenario comparison.

## Recording Script

### 0:00-0:06 — Slide 1: Title

**Show:** Title slide.

**Say:**

> This is the AI Capacity and Delivery Planner, a concept for helping engineering managers make delivery commitments with a clearer view of risk.

### 0:06-0:11 — Slide 2: Contents

**Show:** Contents slide.

**Say:**

> I’ll cover the planning problem, the proposed workflow, the pilot case and roadmap, then show a short working prototype.

### 0:11-0:35 — Slide 3: Problem and Concept

**Show:** Problem, proposed solution, and patent feasibility columns.

**Say:**

> Planning information is split across work backlogs, availability, skills, dependencies, and delivery history. That makes capacity conflicts and skill gaps easy to discover only after a date is committed. The concept is to bring those signals together, explain feasibility and options, and leave every decision with the manager. Patent feasibility has not yet been assessed.

### 0:35-1:03 — Slide 4: Workflow and Architecture

**Show:** Trace the flow from planning sources, through context and planning engines, to manager review and action.

**Say:**

> The proposed workflow connects work and people data, builds a planning context, then evaluates constraints and scenarios. Managers review risks and options before approving any change. The stack shown here is illustrative; today’s prototype demonstrates only a small, deterministic slice of this vision.

### 1:03-1:25 — Slide 5: Strategic Impact and Cost

**Show:** Impact, investment, ROI hypothesis, and pilot de-risk sections.

**Say:**

> The value hypothesis is less manual planning, earlier risk visibility, and fewer re-plans. The effort and forecast improvements shown are pilot targets, not measured results. The proposed pilot starts read-only, measures a baseline, and keeps the manager as the decision owner.

### 1:25-1:39 — Slide 6: Roadmap

**Show:** Roadmap phases and cross-functional needs.

**Say:**

> The roadmap moves from use-case mapping to a prototype, pilot, scenario planning, and scale. The dates and status are from the August deck, so treat this as the original plan rather than a current status report.

### 1:39-1:57 — Slide 7: Demo and Adoption

**Show:** Illustrative scenario and pilot targets.

**Say:**

> This slide's 78 percent probability and six-day improvement are illustrative scenario figures, not outputs from this prototype. The live MVP reports a deterministic health score, not a delivery probability. Adoption and data-coverage figures are proposed pilot targets. Let’s compare that vision with what the MVP does today.

### 1:57-2:05 — Live Demo: Introduce the Prototype

**Show:** Switch to Personal Chat in Agents Playground.

**Say:**

> This prototype uses a sample team and explainable rules. I’ll check a delivery date, find a skill, and review recovery options.

### 2:05-2:34 — Live Demo: Delivery Assessment

**Send:**

```text
Can we deliver POFC Mobile by December 17, 2026?
```

**Show:** Keep the decision, explicit dates, capacity equation, and risks visible.

**Say:**

> December 17 is at risk. The team has 485 available hours against 301 required, so pooled capacity looks fine, but only Resource B qualifies for React Native: that skill is 12 hours short, and the earliest calculable completion is December 21. Deferring the low-priority TASK-3 frees Resource B and brings completion back to December 17. The risk index is deterministic, not a delivery probability.

### 2:34-2:46 — Live Demo: Validate an Earlier Date

**Send:**

```text
Can we deliver POFC Mobile by November 30?
```

**Say:**

> The agent keeps November 30 as the requested date, separate from the December 17 target, and recalculates capacity for that shorter period only. Every skill group is short, so the answer is not feasible, with the evidence shown.

### 2:46-3:00 — Live Demo: Find a Skill

**Send:**

```text
do we have react native expertise?
```

**Say:**

> The sample profile identifies Resource B with intermediate React Native experience from project history and 100 unallocated hours in the window. It also flags Resource C as a beginner, suitable for pairing rather than delivery. That makes an internal skill visible, while still leaving the manager to validate the fit.

### 3:00-3:22 — Live Demo: Review Options

**Send:**

```text
Recommend the best recovery plan
```

**Say:**

> The planner evaluates each option through its scenario engine. Deferring the low-priority TASK-3 frees Resource B, closes the 12-hour React Native gap and brings completion from December 21 back to December 17. Other options are temporary React Native capacity, escalating the backend API dependency, or moving the target to December 21. Each comes with its trade-off; nobody is reassigned automatically.

### 3:22-3:30 — Live Demo: Transition

**Show:** Leave the recommendation visible, then switch back to slide 8.

**Say:**

> This is the working slice today: sample inputs, transparent calculations, and manager-reviewed recommendations.

### 3:30-3:38 — Slide 8: Close

**Show:** Thank-you slide.

**Say:**

> The goal is not to replace engineering managers. It is to surface risk earlier and give them better options before they commit.

## Presenter Notes

- Confirm the slide 6 dates and statuses before recording. If the slide cannot be updated, identify it as the August 2026 roadmap snapshot.
- Rehearse with slide transitions and app response time; target 3:30 and use the 30-second buffer to stay below 4:00.
- Keep each response visible for a few seconds. Avoid scrolling unless needed to show the cited result.
- Use the exact prompts above; the December 17 response includes the skill bottleneck, capacity gap, and dependency risk. The November 30 response intentionally demonstrates the insufficient-data validation path.
- Slide 7's 78 percent probability and six-day improvement are not outputs of the current prototype. Do not present them as validated forecasts.
- Do not show `.env`, API tokens, client secrets, or raw employee data.
- If the app is slow, use a pre-recorded response capture rather than extending the narration.
## Board demonstration runbook (25 minutes, Relay — all 7 capabilities)

This is the verified live walkthrough for leadership and board demos against the current Relay codebase (`http://localhost:5173/`). Every number below is asserted by `packages/data/test/relay-board-demo.test.ts` at the seeded **10 Dec 2026** sprint start (`5 teams`, `29 engineers`, `3 sprints`: **Sprint 43 · 10 Dec – 23 Dec**, **Sprint 44 · 24 Dec – 6 Jan**, **Sprint 45 · 7 Jan – 20 Jan**, `3 exchange requests REQ-101..103`).

### Preflight & clean reset

1. Run in **offline deterministic mode** (`LLM_ENABLED=false`)—or with your verified `openai-compatible` gateway—and `DEMO_AS_OF_DATE=2026-12-10` in `.env` so the demo timeline stays anchored to **10 Dec 2026**.
2. Start (or restart) the in-memory planning API to guarantee a clean baseline:

```powershell
$env:DATA_SOURCE='mock';$env:DATA_STORE='memory';$env:API_AUTH_MODE='dev';$env:NODE_ENV='development';$env:API_PORT='8090';$env:DEMO_AS_OF_DATE='2026-12-10';$env:PLANNING_TEAM_ID='phoenix';$env:PLANNING_TEAM_NAME='Team Phoenix';$env:PLANNING_EPIC_ID='PDS-120851';$env:API_ALLOWED_ORIGINS='http://localhost:5173,http://127.0.0.1:5173'; cd apps\planning-api; node ..\..\node_modules\tsx\dist\cli.mjs src/index.ts
```

3. Start the web app in a second terminal:

```powershell
cd apps\web; node ..\..\node_modules\vite\bin\vite.js --host 127.0.0.1 --port 5173
```

4. Open `http://127.0.0.1:5173/`, refresh, and confirm:
   - Sprint dropdown shows **Sprint 43 · 10 Dec – 23 Dec**, **Sprint 44 · 24 Dec – 6 Jan**, **Sprint 45 · 7 Jan – 20 Jan**.
   - **Acting as** → `Program manager · all teams, read-only` shows **5 teams, 29 engineers, 1716h capacity, 1071h scheduled, 645h unreserved, 0 at risk**.
   - **Team Phoenix** → Sprint 43 shows **360h remaining capacity, 132h scheduled, 228h unreserved, Delivery health: Feasible**, and `AHA-101` is **Not planned**.
   - No leave is recorded on Priya or Arjun, and no loans are active.
5. **Quick reset points:**
   - **1-click full reset between groups:** open **Settings → Reset demo data → Confirm reset** (enabled only in local `mock` + `memory` + `dev` sandbox mode). This restores all five teams, drafts, leave, approvals, and loans to the clean baseline without restarting the server.
   - Alternative full reset: restart the API terminal (in-memory store re-seeds cleanly in seconds).
   - Undo only applied leave: open **My team → People & availability** and click **Remove** next to the leave entry.
   - Never display `.env`, API tokens, or real employee data.

---

### Pillar 1 — Predictable sprint planning (0:00–17:00)

#### 1. Program-level visibility (0:00–2:00)
- **Acting as:** `Program manager · all teams, read-only` → **Engineering overview** (Sprint 43 · 10 Dec – 23 Dec).
- **Show:** 5 teams, 29 engineers, **1716h** effective capacity, **1071h** scheduled (62%), **645h** unreserved, **0 at risk**, per-team utilization bars, consolidated risks, and the **View scope** selector (`Viewing All engineering teams · Read-only access`).
- **Say:** *"Leadership gets a consolidated, read-only view across every team, powered by the exact same scheduling engine managers use—no manual spreadsheets."*

#### 2. Execution intelligence (2:00–4:00)
- **Acting as:** switch to `Alex Morgan · Phoenix manager` → **Overview**, then **Sprint planning → Sprint progress**.
- **Show:** Sprint 43 baseline (**360h** capacity, **132h** scheduled, **228h** unreserved, **Feasible**). In Sprint progress, show the 8 published Jira stories (1 closed, 144h remaining, 12h forecast carry-over) and expand blocked item `MOB-182` (blocked on `API-311`).
- **Say:** *"Before committing to new scope, the manager sees current Jira commitments, blockers, and remaining effort in one place."*

#### 3. Requirement intelligence (4:00–7:00)
- **Navigate:** **Sprint planning → Backlog & stories** → select **`AHA-101 · Offline forecast collaboration`** (Target: **15 Jan 2027**).
- **Action:** click **Generate stories with AI**.
- **Show:** **8 stories · 160h estimated · 16 child items** with skills, estimates, dependencies, and acceptance criteria. Briefly open one story's edit dialog to show every suggestion is editable, then cancel.
- **Say:** *"Instead of starting from a blank page, Relay drafts a skill- and dependency-aware breakdown that the manager can refine."*

#### 4. Sprint planning & delivery forecasting (7:00–10:00)
- **Action:** click **Build sprint plan** → review the preview (**AHA-101 forecast: 11 Jan 2027 · On track** against the 15 Jan deadline). Optionally show changing one engineer dropdown to demonstrate manager override, then click **Apply draft allocation**.
- **Navigate:** **Sprint planning → Delivery forecast**.
- **Show:** Every Phoenix requirement is **On track** (`AHA-101` 11 Jan, `AHA-102` 22 Dec, `AHA-103` 28 Dec, `AHA-104` 14 Dec) and Overview stays **Feasible**.
- **Important:** Do **not** approve or publish yet—keeping `AHA-101` as a draft lets the recovery engine safely reallocate eligible draft stories in the next step while protecting published Jira commitments.

#### 5. Unexpected leave, risk & recovery (10:00–15:00)
- **Action:** click **Simulate change** → defaults automatically to **Priya Nair** (`Mobile, API`), **10 Dec 2026 – 16 Dec 2026** (5 working days) → click **Calculate impact**.
- **Show the graphical What-If comparison:**
  - Summary card: **Priya Nair · 10 Dec – 16 Dec · −30h**.
  - Health strip: **Original: Feasible → Leave impact: At risk → Recovery: Feasible**.
  - Timeline bars vs. the **15 Jan deadline** line: **Original plan `11 Jan` (On track)** → **With leave `18 Jan` (At risk)** → **Recovery `12 Jan` (On track)**.
  - Proposed reallocations below: 3 draft moves (`MOB-201` Priya→Maya, `MOB-203` Priya→Dev, `MOB-208` Neha S44→S45).
- **Deliberately apply the problem first:** click **Apply leave only**, then open **Overview**.
- **Pause and show the board:** Delivery health has flipped from **Feasible** to **At risk**, and remaining capacity dropped from **360h** to **330h**.
- **Now recover:** open **Sprint planning → Backlog & stories** → **AHA-101** → **Build sprint plan** → **Apply draft allocation** → return to **Overview**.
- **Show:** `AHA-101` recovers from **18 Jan (At risk)** to **12 Jan (On track)** and Overview returns to **Feasible**—without cancelling Priya's leave or adding headcount.

#### 6. Manager approval & mock Jira publishing (15:00–17:00)
- **Action:** click **Review plan → Approve plan → Publish to mock Jira → Confirm publish**.
- **Show:** Open **Sprint progress** to confirm the 8 stories are now published in mock Jira.
- **Say:** *"AI proposes and the engine validates, but the manager owns the commitment and nothing writes to Jira until approved."*

---

### Pillar 2 — Cross-team capacity exchange & resource optimization (17:00–25:00)

#### 7. Shortage vs. supply — direct loan (17:00–20:30)
- **Acting as:** switch to `Farah Siddiqui · Nova manager` → **Capacity exchange** → select **Sprint 44** (`24 Dec – 6 Jan`).
- **Show:** **Nova** has **84h capacity, 0h unreserved, 84h sprint gap**, while **Orion** has **480h capacity, 192h unreserved, 4 unallocated engineers**.
- **Action:** open **Resource requests → REQ-101** (Nova needs 1 Backend engineer, S44–S45).
- **Show:** Preview the recommended **Orion** direct match (`OR-04 · Backend engineer`, identity masked until donor approval): **108h offered**, Nova gap **102h → 0h**, **0 draft moves**, Orion commitments stay **On track**.
- **Two-manager approval:**
  1. As **Farah (Nova)**, click **Request loan**.
  2. Switch **Acting as** to `Rhea Malhotra · Orion manager` → **Approvals & loans** → click **Approve as lending manager** (engineer identity is now revealed to both managers).
  3. Switch back to `Farah Siddiqui · Nova manager` → click **Accept & activate**.

#### 8. Advanced resource optimization — workload consolidation (20:30–23:30)
- **Acting as:** switch to `Imran Qureshi · Vega manager` → **Capacity exchange → Resource requests → REQ-103** (Vega needs 1 Java engineer, S44–S45).
- **Show:** Preview the **Atlas** consolidation match (`AT-04 · Backend engineer`): Atlas has **0 fully free engineers**, yet the engine identifies **8 eligible draft stories** that can be redistributed among qualified Atlas teammates to free **108h**, closing Vega's gap **102h → 0h** while every Atlas requirement stays **On track**.
- **Two-manager approval:** Request loan as **Imran (Vega)** → switch to `Karan Bhatia · Atlas manager` and click **Approve as lending manager** → switch back to **Imran (Vega)** and click **Accept & activate**.

#### 9. Program AI assistant & close (23:30–25:00)
- **Acting as:** switch back to `Program manager · all teams, read-only` → **AI assistant**.
- **Ask:** `Which teams have available engineering capacity?` and `Which teams are at risk of missing their delivery commitments?`
- **Optional Q&A prompt (on Phoenix):** `What if Arjun takes five days of leave?` (shows the high-priority warning protecting blocked `MOB-182`, owned by `API-311`).
- **Close:** *"Relay moves engineering planning from reactive spreadsheets to predictable delivery and collaborative talent utilization—the right people, with the right skills, on the right priorities, at the right time, with managers always in control."*

### Quick reference card (verified numbers)

| Checkpoint | Verified value |
| --- | --- |
| Sprint calendar | S43 `10 Dec – 23 Dec` · S44 `24 Dec – 6 Jan` · S45 `7 Jan – 20 Jan` |
| Program overview (Sprint 43) | 5 teams · 29 engineers · 1716h cap · 1071h scheduled · 645h unreserved · 0 at risk |
| Phoenix baseline (Sprint 43) | 360h cap · 132h scheduled · 228h unreserved · **Feasible** |
| AHA-101 breakdown & forecast | 8 stories · 16 subtasks · 160h · **11 Jan 2027** (target 15 Jan) |
| Priya Nair leave (10–16 Dec) | −30h (cap 360h → 330h) · AHA-101 **18 Jan (At risk)** |
| Recovery (3 draft moves) | AHA-101 **12 Jan (On track)** · Phoenix back to **Feasible** |
| Nova shortage (Sprint 44) | 84h cap · 0h free · 84h gap · **REQ-101** filled by **Orion** (`OR-04`, 0 moves) |
| Vega Java need (Sprint 44–45) | **REQ-103** filled by **Atlas** (`AT-04`, **8 draft moves**, gap `102h → 0h`, Atlas stays On track) |

---

### Presentation cautions

- State clearly that mock data is illustrative, not live Jira/Workday production data.
- Forecasts are deterministic schedule calculations, not statistical probabilities.
- Unreserved hours are a planning signal, never automatic lendable capacity—every loan is validated against skills, calendars, and donor commitments.
- Program Managers are strictly read-only; the server enforces this independently of the UI.

## Extended demo: release walkthrough and Talent Exchange

For a condensed 10-step checklist, see [relay.md](relay.md#walkthrough-happy-path).
