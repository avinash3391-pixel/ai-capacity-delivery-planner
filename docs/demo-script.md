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