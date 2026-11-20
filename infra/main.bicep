targetScope = 'subscription'

@minLength(1)
@maxLength(40)
@description('azd environment name; used for the resource group and resource names.')
param environmentName string

@minLength(1)
param location string

@allowed(['dev', 'test', 'prod'])
@description('Deployment stage: sizing, redundancy and retention follow it.')
param stage string = 'dev'

@description('Client id of the Entra app registration that exposes the planner API (v2 tokens, app roles Planner.*).')
param apiAppId string

@allowed(['mock', 'real'])
param dataSource string = 'mock'

param llmEnabled bool = true
@description('Proactive Teams alerts and the Monday digest (FEATURE_PROACTIVE_ALERTS).')
param proactiveAlerts bool = true
param enableApim bool = true
param enableAiSearch bool = false
param apimPublisherEmail string = 'platform-team@example.com'

@description('Model deployments in order router, specialist, embedding: name, version, sku and capacity (thousand tokens/minute).')
param models array = [
  { name: 'gpt-4.1-mini', version: '2025-04-14', sku: 'GlobalStandard', capacity: 50 }
  { name: 'gpt-4.1', version: '2025-04-14', sku: 'GlobalStandard', capacity: 30 }
  { name: 'text-embedding-3-large', version: '1', sku: 'Standard', capacity: 50 }
]

@description('Base64 of a JSON object of non-secret settings (env name -> value) for every service, e.g. {"JIRA_BASE_URL":"https://..."}.')
param appSettingsBase64 string = ''

@secure()
@description('Base64 of a JSON object of secret settings (env name -> value), stored in Key Vault, e.g. {"JIRA_API_TOKEN":"..."}.')
param secretSettingsBase64 string = ''

@description('Set by azd/CD once each app exists, so re-provisioning keeps the running image.')
param planningApiExists bool = false
param mcpServerExists bool = false
param teamsBotExists bool = false
param syncWorkerExists bool = false
param forecastServiceExists bool = false
param webExists bool = false

var tags = { 'azd-env-name': environmentName, stage: stage }

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module resources 'resources.bicep' = {
  name: 'planner-resources'
  scope: rg
  params: {
    environmentName: environmentName
    location: location
    tags: tags
    stage: stage
    apiAppId: apiAppId
    dataSource: dataSource
    llmEnabled: llmEnabled
    proactiveAlerts: proactiveAlerts
    enableApim: enableApim
    enableAiSearch: enableAiSearch
    apimPublisherEmail: apimPublisherEmail
    models: models
    appSettings: empty(appSettingsBase64) ? {} : json(base64ToString(appSettingsBase64))
    secretSettings: empty(secretSettingsBase64) ? {} : json(base64ToString(secretSettingsBase64))
    exists: {
      'planning-api': planningApiExists
      'mcp-server': mcpServerExists
      'teams-bot': teamsBotExists
      'sync-worker': syncWorkerExists
      'forecast-service': forecastServiceExists
      web: webExists
    }
  }
}

output AZURE_LOCATION string = location
output AZURE_TENANT_ID string = tenant().tenantId
output AZURE_RESOURCE_GROUP string = rg.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = resources.outputs.registryEndpoint
output AZURE_CONTAINER_REGISTRY_NAME string = resources.outputs.registryName
output AZURE_KEY_VAULT_NAME string = resources.outputs.keyVaultName
output MIGRATION_JOB_NAME string = resources.outputs.migrationJobName
output PLANNER_APP_NAMES string = resources.outputs.appNames
output PLANNER_API_URL string = resources.outputs.apiUrl
output PLANNER_WEB_URL string = resources.outputs.webUrl
output PLANNER_MCP_URL string = resources.outputs.mcpUrl
output PLANNER_GATEWAY_URL string = resources.outputs.gatewayUrl
output BOT_ID string = resources.outputs.botId
output BOT_ENDPOINT string = resources.outputs.botEndpoint
