#!/bin/sh
# Applies database migrations with the Container Apps job, then waits for the execution to finish.
# MIGRATION_IMAGE overrides the image (CD runs the new planning-api image before rolling out the apps).
set -eu

rg="$(azd env get-value AZURE_RESOURCE_GROUP)"
job="$(azd env get-value MIGRATION_JOB_NAME)"
api="$(azd env get-value PLANNER_APP_NAMES | tr ',' '\n' | sed -n 's/^planning-api=//p')"
image="${MIGRATION_IMAGE:-$(az containerapp show -g "$rg" -n "$api" --query 'properties.template.containers[0].image' -o tsv)}"

case "$image" in
  *containerapps-helloworld*) echo "planning-api has no release image yet; skipping migrations."; exit 0 ;;
esac

az containerapp job update -g "$rg" -n "$job" --image "$image" -o none
execution="$(az containerapp job start -g "$rg" -n "$job" --query name -o tsv)"
echo "Migration execution $execution started with $image"

attempt=0
while [ "$attempt" -lt 90 ]; do
  status="$(az containerapp job execution show -g "$rg" -n "$job" --job-execution-name "$execution" --query properties.status -o tsv)"
  case "$status" in
    Succeeded) echo "Migrations applied."; exit 0 ;;
    Failed | Stopped | Degraded) echo "Migration execution $execution ended: $status" >&2; exit 1 ;;
  esac
  attempt=$((attempt + 1))
  sleep 10
done
echo "Timed out waiting for migration execution $execution" >&2
exit 1
