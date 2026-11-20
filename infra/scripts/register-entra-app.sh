#!/bin/sh
# Creates or updates the Entra app registration for the planner API, the dashboard SPA and Teams tab SSO.
# Usage: infra/scripts/register-entra-app.sh <display-name> <dashboard-url>   (needs Application Administrator)
# Prints the client id to use as AZURE_API_APP_ID. Assign users or groups to the Planner.* roles afterwards.
set -eu

name="${1:-capacity-planner}"
dashboard_url="${2:-http://localhost:5173}"
dashboard_host="$(printf '%s' "$dashboard_url" | sed -E 's#^https?://##; s#/.*$##')"

app_id="$(az ad app list --display-name "$name" --query '[0].appId' -o tsv)"
if [ -z "$app_id" ]; then
  app_id="$(az ad app create --display-name "$name" --sign-in-audience AzureADMyOrg --query appId -o tsv)"
fi
object_id="$(az ad app show --id "$app_id" --query id -o tsv)"
az ad sp show --id "$app_id" -o none 2>/dev/null || az ad sp create --id "$app_id" -o none

# Fixed ids keep the roles and scope stable across re-runs (Entra rejects id changes on existing entries).
scope_id="7d3c1f52-4b8e-4a51-9f0e-2c6a1b8d5e01"
role() {
  printf '{"allowedMemberTypes":["User","Application"],"displayName":"%s","description":"%s","id":"%s","isEnabled":true,"value":"%s"}' \
    "$1" "$2" "$3" "$1"
}
roles="[$(role Planner.Admin 'Administer the planner for all teams' 2f1e6a8c-0b4d-4c7e-9a3f-5d8b7c6e1a02),\
$(role Planner.Program 'Program view across teams' 3a2f7b9d-1c5e-4d8f-8b4a-6e9c8d7f2b03),\
$(role Planner.Manager 'Plan, simulate and approve actions for a team' 4b3a8cae-2d6f-4e9a-9c5b-7fad9e8a3c04),\
$(role Planner.TeamLead 'Plan and simulate for a team' 5c4b9dbf-3e7a-4fab-8d6c-8abeaf9b4d05),\
$(role Planner.Viewer 'Read team plans' 6d5caec0-4f8b-4abc-9e7d-9bcfb0ac5e06)]"

uris="\"api://$app_id\""
case "$dashboard_url" in
  https://*) uris="$uris,\"api://$dashboard_host/$app_id\"" ;;
esac

az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$object_id" --headers 'Content-Type=application/json' --body "{
  \"identifierUris\": [$uris],
  \"appRoles\": $roles,
  \"spa\": { \"redirectUris\": [\"$dashboard_url\"] },
  \"api\": {
    \"requestedAccessTokenVersion\": 2,
    \"oauth2PermissionScopes\": [{
      \"id\": \"$scope_id\", \"value\": \"access_as_user\", \"type\": \"User\", \"isEnabled\": true,
      \"adminConsentDisplayName\": \"Use the capacity planner\",
      \"adminConsentDescription\": \"Lets the app call the capacity planner API as the signed-in user.\",
      \"userConsentDisplayName\": \"Use the capacity planner\",
      \"userConsentDescription\": \"Lets the app call the capacity planner API as you.\"
    }]
  }
}"

# Teams desktop/mobile and Teams web clients may request tokens silently (tab SSO).
az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$object_id" --headers 'Content-Type=application/json' --body "{
  \"api\": { \"preAuthorizedApplications\": [
    { \"appId\": \"1fec8e78-bce4-4aaf-ab1b-5451cc387264\", \"delegatedPermissionIds\": [\"$scope_id\"] },
    { \"appId\": \"5e3ce6c0-2b1f-4285-8d4b-75ee78787346\", \"delegatedPermissionIds\": [\"$scope_id\"] }
  ] }
}"

echo "AZURE_API_APP_ID=$app_id"
