# Local Server Setup

This guide covers starting and checking the AI Capacity & Delivery Planner on a
Windows development machine.

## Prerequisites

- Node.js 20 or later
- npm
- Project dependencies installed with `npm install`

The local demo uses mock enterprise data by default. It includes illustrative
leave dates for demonstrating leave questions; they are not actual employee
schedules. Jira, Workday, and LLM credentials are not required for the basic
server or planner demo.

## Start the server

1. Open PowerShell in the project root:

   ```powershell
   cd C:\Users\1040350\Downloads\ai-capacity-delivery-planner
   ```

2. If this is a fresh checkout, install dependencies:

   ```powershell
   npm install
   ```

3. Make sure a local `.env` file exists. To create one from the included
   development template:

   ```powershell
   Copy-Item environment.example .env
   ```

   The development configuration uses port `3978` and enables the
   unauthenticated local Playground flow. Do not use that authentication
   bypass in production or expose the local server publicly.

4. Start the development server:

   ```powershell
   npm run dev
   ```

   Leave this terminal open while using the server. The process watches source
   files and restarts when they change.

## Check that it is running

Open this URL in a browser:

```text
http://localhost:3978/
```

The health response should report the service as `running` and show
`/api/messages` as the messaging endpoint.

The messaging endpoint URL is:

```text
http://localhost:3978/api/messages
```

This endpoint is for bot/Playground message requests (HTTP `POST`), not a
webpage. Opening it directly in a browser sends an HTTP `GET`, so a response
such as `Cannot GET /api/messages` is expected and does not mean the server is
down. Use `http://localhost:3978/` for the browser health check and the
Playground below to send messages.

## Optional: test in Microsoft 365 Agents Playground

Install the Playground once if it is not already available:

```powershell
npm install -g @microsoft/m365agentsplayground
```

Open a second PowerShell window and run:

```powershell
agentsplayground -e http://localhost:3978/api/messages -c emulator
```

Open `http://localhost:56150` if the Playground does not open automatically,
then start a chat and send:

```text
Can we deliver POFC Mobile by December 17, 2026?
```

To verify the ambiguity checks, also try:

```text
Can we deliver POFC Mobile by November 30?
When can we deliver the POFC app?
```

Other example prompts:

```text
Show team capacity
What is our bandwidth for the current sprint?
List tasks that are unassigned
Who has React Native experience?
Recommend the best recovery plan
```

Bandwidth questions are scoped to the current sprint, not annual capacity. The
demo reports remaining work assigned to that sprint; it does not claim
unallocated availability.

## Stop the server

In the terminal running `npm run dev`, press **Ctrl+C**.

## Troubleshooting

- **Port 3978 is already in use:** stop the other process using that port, or
  set a different `PORT` in `.env` and use that port in the URLs and Playground
  command.
- **`npm` or `node` is not recognized:** install Node.js 20 or later, then
  reopen PowerShell.
- **The Playground cannot connect:** confirm the server is still running and
  that its endpoint URL uses the same port as `PORT` in `.env`.
- **Validate the project:** run `npm test` and `npm run typecheck` from the
  project root.
