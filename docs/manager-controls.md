# Manager controls

Manager controls change the planner's effective planning dataset only. They do not update Workday, Jira, Microsoft Graph or another team's source membership. Managers (`Planner.Manager`) and administrators (`Planner.Admin`) require the `team:write` scope; team leads and viewers can read plans but cannot change these records.

## Open Team setup

Open the **Planner** tab in Teams, or the web planner, and select **Team setup**. The page uses the same API and planning engine as Teams chat, the API, MCP and the sync worker.

## Add or remove a team member

The directory contains connector-known employees from the current team and other teams.

1. Search by person, role, skill or source team.
2. Select **Other teams** to find a person whose source `teamId` differs from the planning team.
3. Select **Add to plan** to create a manager `INCLUDE` override. The person is added to the effective planner roster and their capacity/skills participate in the next assessment.
4. Select **Remove from plan** for someone already included. This creates a manager `EXCLUDE` override and removes the person only from this plan.
5. Select **Revert to source** to remove the manager override and restore the Workday/connector membership result.

A cross-team addition is temporary planning capacity, not a transfer. It does not change the person's assignment, manager, home team or enterprise directory record. The source team remains visible in the roster and in the returned `sourceTeamId` field.

Unknown people cannot be added by typing an identity. A connector-known employee record is required so capacity, skills, location and identity mapping remain validated.

## Record leave not yet in Workday

Under **Manager-reported leave**:

1. Select an effective planning-team member.
2. Enter start date and end date, with optional hours per day.
3. Record the reason and select **Add leave**.
4. Use **Edit** to revise it or **Remove** to revoke it.

Manager leave becomes a dated `MANAGER` leave period in the effective dataset. It reduces available capacity immediately. If a later Workday response covers the same person and date range, the manager record is marked reconciled and is not deducted twice. Its audit history remains available.

## Supply or correct planning values

When Jira or another source does not provide enough information, the system returns a structured required-input response instead of guessing. Managers can provide:

- Planning/development start and end dates
- Hours per workday and workdays per week
- Current sprint
- Target work item and target date

Changes can be made in **Development dates and target** or in assistant missing-input fields. **Revert to source** removes the manager settings and returns the plan to connector/configured values.

## Audit and idempotency

Every create, update, remove and revert appends an audit event with actor, subject and revision details. Mutating requests accept an `Idempotency-Key`, so a retry returns the existing result instead of creating a duplicate override.

## API summary

| Operation | Endpoint |
| --- | --- |
| List directory and effective status | `GET /v1/teams/{teamId}/members` |
| Add/remove a member override | `POST /v1/teams/{teamId}/manager-overrides/membership` |
| Revert membership to source | `POST /v1/teams/{teamId}/manager-overrides/membership/{id}/revoke` |
| List manager leave | `GET /v1/teams/{teamId}/manager-overrides/leave` |
| Add/update leave | `POST /v1/teams/{teamId}/manager-overrides/leave` |
| Revoke leave | `POST /v1/teams/{teamId}/manager-overrides/leave/{id}/revoke` |
| Get planning overrides | `GET /v1/teams/{teamId}/manager-overrides/planning` |
| Save planning values | `POST /v1/teams/{teamId}/manager-overrides/planning` |
| Revert planning values | `POST /v1/teams/{teamId}/manager-overrides/planning/revoke` |

See [data-platform.md](data-platform.md) for persistence and RLS, and [planning-engine.md](planning-engine.md) for how the effective capacity is used.
