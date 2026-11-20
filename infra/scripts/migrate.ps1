# Applies database migrations with the Container Apps job, then waits for the execution to finish.
# $env:MIGRATION_IMAGE overrides the image (CD runs the new planning-api image before rolling out the apps).
$ErrorActionPreference = 'Stop'

$rg = azd env get-value AZURE_RESOURCE_GROUP
$job = azd env get-value MIGRATION_JOB_NAME
$api = ((azd env get-value PLANNER_APP_NAMES) -split ',' | Where-Object { $_ -like 'planning-api=*' }) -replace '^planning-api=', ''
$image = if ($env:MIGRATION_IMAGE) { $env:MIGRATION_IMAGE } else {
  az containerapp show -g $rg -n $api --query 'properties.template.containers[0].image' -o tsv
}

if ($image -like '*containerapps-helloworld*') {
  Write-Output 'planning-api has no release image yet; skipping migrations.'
  exit 0
}

az containerapp job update -g $rg -n $job --image $image -o none
$execution = az containerapp job start -g $rg -n $job --query name -o tsv
Write-Output "Migration execution $execution started with $image"

for ($attempt = 0; $attempt -lt 90; $attempt++) {
  $status = az containerapp job execution show -g $rg -n $job --job-execution-name $execution --query properties.status -o tsv
  if ($status -eq 'Succeeded') { Write-Output 'Migrations applied.'; exit 0 }
  if ($status -in 'Failed', 'Stopped', 'Degraded') { Write-Error "Migration execution $execution ended: $status" }
  Start-Sleep -Seconds 10
}
Write-Error "Timed out waiting for migration execution $execution"
