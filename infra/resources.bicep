param environmentName string
param location string
param tags object
@allowed(['dev', 'test', 'prod'])
param stage string
param apiAppId string
param dataSource string
param llmEnabled bool
param proactiveAlerts bool
param enableApim bool
param enableAiSearch bool
param apimPublisherEmail string
param models array
param appSettings object
@secure()
param secretSettings object
@description('Whether each app already exists (keeps its running image when re-provisioning).')
param exists object

var token = toLower(uniqueString(subscription().id, resourceGroup().id, environmentName))
var isProd = stage == 'prod'
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  keyVaultSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  metricsPublisher: '3913510d-42f4-4e42-8a64-420c390055eb'
  busSender: '69a216fc-b8fb-44d8-bc22-1f3c2cd27a39'
  busReceiver: '4f6d3b9b-027b-4f4c-9142-0e5a2a2247e0'
  blobContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
  openAiUser: '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
  cognitiveServicesUser: 'a97b65f3-24c7-4388-baec-2e87135dc908'
  searchIndexContributor: '8ebe5a00-799e-43f5-93ac-243d3dce84a7'
  searchServiceContributor: '7ca78c08-252a-4471-8644-bb5ff32d4ba0'
}

// One identity per workload: 0 api, 1 mcp, 2 bot, 3 worker, 4 migrations (PostgreSQL Entra admin), 5 edge (web, forecast).
var identityNames = ['api', 'mcp', 'bot', 'worker', 'migrations', 'edge']
var dataApps = [0, 1, 2, 3]

resource identities 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = [
  for name in identityNames: {
    name: 'id-${name}-${token}'
    location: location
    tags: tags
  }
]

// ---------- Monitoring ----------
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${token}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: isProd ? 90 : 30
  }
}

resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-${token}'
  location: location
  tags: tags
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    DisableLocalAuth: true
  }
}

// ---------- Network: apps subnet + private PostgreSQL ----------
resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: 'vnet-${token}'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.40.0.0/16'] }
    subnets: [
      {
        name: 'apps'
        properties: {
          addressPrefix: '10.40.0.0/23'
          delegations: [{ name: 'apps', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'postgres'
        properties: {
          addressPrefix: '10.40.2.0/28'
          delegations: [{ name: 'postgres', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
        }
      }
    ]
  }
}

// ---------- Secrets and images ----------
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-${token}'
  location: location
  tags: tags
  properties: {
    tenantId: tenant().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

var settingSecretNames = map(items(secretSettings), setting => toLower(replace(setting.key, '_', '-')))
var keyVaultSecretNames = concat(['redis-url'], settingSecretNames)

resource settingSecrets 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = [
  for setting in items(secretSettings): {
    parent: vault
    name: toLower(replace(setting.key, '_', '-'))
    properties: { value: string(setting.value) }
  }
]

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'cr${token}'
  location: location
  tags: tags
  sku: { name: isProd ? 'Standard' : 'Basic' }
  properties: {
    adminUserEnabled: false
  }
}

// ---------- Data ----------
var postgresName = 'psql-${token}'

resource postgresDns 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: '${postgresName}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags
}

resource postgresDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = {
  parent: postgresDns
  name: 'planner-vnet'
  location: 'global'
  properties: {
    virtualNetwork: { id: vnet.id }
    registrationEnabled: false
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresName
  location: location
  tags: tags
  sku: isProd ? { name: 'Standard_D2ds_v5', tier: 'GeneralPurpose' } : { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    storage: { storageSizeGB: isProd ? 128 : 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: isProd ? 35 : 7, geoRedundantBackup: isProd ? 'Enabled' : 'Disabled' }
    highAvailability: { mode: isProd ? 'ZoneRedundant' : 'Disabled' }
    network: {
      delegatedSubnetResourceId: vnet.properties.subnets[1].id
      privateDnsZoneArmResourceId: postgresDns.id
      publicNetworkAccess: 'Disabled'
    }
    authConfig: { activeDirectoryAuth: 'Enabled', passwordAuth: 'Disabled', tenantId: tenant().tenantId }
  }
  dependsOn: [postgresDnsLink]
}

// Flexible Server rejects concurrent child operations, so these are chained.
resource postgresExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: postgres
  name: 'azure.extensions'
  properties: { value: 'VECTOR', source: 'user-override' }
}

resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: 'planner'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
  dependsOn: [postgresExtensions]
}

module postgresAdmin 'postgres-admin.bicep' = {
  name: 'postgres-entra-admin'
  params: {
    serverName: postgres.name
    principalId: identities[4].properties.principalId
    principalName: identities[4].name
  }
  dependsOn: [database]
}

resource redis 'Microsoft.Cache/redis@2024-03-01' = {
  name: 'redis-${token}'
  location: location
  tags: tags
  properties: {
    sku: isProd ? { name: 'Standard', family: 'C', capacity: 1 } : { name: 'Basic', family: 'C', capacity: 0 }
    enableNonSslPort: false
    minimumTlsVersion: '1.2'
    redisVersion: '6'
  }
}

resource redisUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: vault
  name: 'redis-url'
  properties: { value: 'rediss://:${redis.listKeys().primaryKey}@${redis.properties.hostName}:6380' }
}

resource bus 'Microsoft.ServiceBus/namespaces@2022-10-01-preview' = {
  name: 'sb-${token}'
  location: location
  tags: tags
  sku: { name: 'Standard', tier: 'Standard' }
  properties: { disableLocalAuth: true, minimumTlsVersion: '1.2' }
}

resource topic 'Microsoft.ServiceBus/namespaces/topics@2022-10-01-preview' = {
  parent: bus
  name: 'planner-events'
  properties: {
    requiresDuplicateDetection: true
    duplicateDetectionHistoryTimeWindow: 'PT5M'
    defaultMessageTimeToLive: 'P1D'
  }
}

// Mirrors plannerSubscriptions in packages/data/src/ports.ts; the subject travels as sys.Label.
var busSubscriptions = [
  { name: 'snapshot-recompute', filter: 'sys.Label IN (\'source.changed\', \'snapshot.recompute\')', lock: 'PT1M', deliveries: 10 }
  { name: 'alerts-evaluate', filter: 'sys.Label = \'alerts.evaluate\'', lock: 'PT1M', deliveries: 10 }
  { name: 'knowledge-ingest', filter: 'sys.Label = \'knowledge.ingest\'', lock: 'PT5M', deliveries: 5 }
  { name: 'teams-delivery', filter: 'sys.Label IN (\'alerts.deliver\', \'digest.deliver\')', lock: 'PT1M', deliveries: 10 }
]

resource subscriptions 'Microsoft.ServiceBus/namespaces/topics/subscriptions@2022-10-01-preview' = [
  for subscription in busSubscriptions: {
    parent: topic
    name: subscription.name
    properties: {
      lockDuration: subscription.lock
      maxDeliveryCount: subscription.deliveries
      deadLetteringOnMessageExpiration: true
      defaultMessageTimeToLive: 'P1D'
    }
  }
]

// Replacing $Default removes the catch-all TrueFilter.
resource subscriptionRules 'Microsoft.ServiceBus/namespaces/topics/subscriptions/rules@2022-10-01-preview' = [
  for (subscription, i) in busSubscriptions: {
    parent: subscriptions[i]
    name: '$Default'
    properties: {
      filterType: 'SqlFilter'
      sqlFilter: { sqlExpression: subscription.filter }
    }
  }
]

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'st${token}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: isProd ? 'Standard_ZRS' : 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    defaultToOAuthAuthentication: true
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 14 }
    containerDeleteRetentionPolicy: { enabled: true, days: 14 }
  }
}

resource snapshotContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'plan-snapshots'
}

resource auditContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'audit-export'
}

// Write-once audit export (time-based retention; lock the policy after review to make it irrevocable).
resource auditRetention 'Microsoft.Storage/storageAccounts/blobServices/containers/immutabilityPolicies@2023-05-01' = {
  parent: auditContainer
  name: 'default'
  properties: {
    immutabilityPeriodSinceCreationInDays: isProd ? 2555 : 30
    allowProtectedAppendWrites: false
  }
}

// ---------- AI ----------
resource ai 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: 'ais-${token}'
  location: location
  tags: tags
  kind: 'AIServices'
  sku: { name: 'S0' }
  properties: {
    customSubDomainName: 'ais-${token}'
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
  }
}

@batchSize(1)
resource modelDeployments 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = [
  for model in models: {
    parent: ai
    name: model.name
    sku: { name: model.sku, capacity: model.capacity }
    properties: {
      model: { format: 'OpenAI', name: model.name, version: model.version }
    }
  }
]

resource search 'Microsoft.Search/searchServices@2023-11-01' = if (enableAiSearch) {
  name: 'srch-${token}'
  location: location
  tags: tags
  sku: { name: 'basic' }
  properties: {
    disableLocalAuth: true
    replicaCount: isProd ? 2 : 1
    partitionCount: 1
  }
}

// ---------- Role assignments (least privilege per workload) ----------
resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for (name, i) in identityNames: {
    scope: registry
    name: guid(registry.id, identities[i].id, roles.acrPull)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource metricsPublisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for (name, i) in identityNames: {
    scope: appInsights
    name: guid(appInsights.id, identities[i].id, roles.metricsPublisher)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.metricsPublisher)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource secretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for i in dataApps: {
    scope: vault
    name: guid(vault.id, identities[i].id, roles.keyVaultSecretsUser)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsUser)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource openAiUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for i in dataApps: {
    scope: ai
    name: guid(ai.id, identities[i].id, roles.openAiUser)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.openAiUser)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource contentSafetyUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for i in dataApps: {
    scope: ai
    name: guid(ai.id, identities[i].id, roles.cognitiveServicesUser)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.cognitiveServicesUser)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

// api, bot and worker write plan snapshots; the worker also writes the audit export.
resource blobContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for i in [0, 2, 3]: {
    scope: storage
    name: guid(storage.id, identities[i].id, roles.blobContributor)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobContributor)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

// The sync worker dispatches the outbox and consumes its subscriptions; the bot consumes teams-delivery.
resource busRoles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for role in [roles.busSender, roles.busReceiver]: {
    scope: bus
    name: guid(bus.id, identities[3].id, role)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
      principalId: identities[3].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource botBusReceiver 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: subscriptions[3]
  name: guid(bus.id, identities[2].id, roles.busReceiver)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.busReceiver)
    principalId: identities[2].properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource searchIndexContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for i in dataApps: if (enableAiSearch) {
    scope: search
    name: guid(resourceGroup().id, 'srch', identities[i].id, roles.searchIndexContributor)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.searchIndexContributor)
      principalId: identities[i].properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource searchServiceContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (enableAiSearch) {
  scope: search
  name: guid(resourceGroup().id, 'srch', identities[3].id, roles.searchServiceContributor)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.searchServiceContributor)
    principalId: identities[3].properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---------- Container Apps ----------
resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${token}'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
    vnetConfiguration: {
      infrastructureSubnetId: vnet.properties.subnets[0].id
      internal: false
    }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    zoneRedundant: isProd
  }
}

var names = {
  api: 'ca-api-${token}'
  mcp: 'ca-mcp-${token}'
  bot: 'ca-bot-${token}'
  worker: 'ca-worker-${token}'
  forecast: 'ca-forecast-${token}'
  web: 'ca-web-${token}'
}
var domain = environment.properties.defaultDomain
var apiUrl = 'https://${names.api}.${domain}'
var webUrl = 'https://${names.web}.${domain}'
var apimName = 'apim-${token}'
var gatewayUrl = enableApim ? 'https://${apimName}.azure-api.net/planner' : apiUrl
var keyVaultUri = 'https://${vault.name}${az.environment().suffixes.keyvaultDns}/'
var postgresHost = '${postgres.name}.postgres.database.azure.com'

func databaseUrl(user string, host string) string => 'postgresql://${user}@${host}:5432/planner?sslmode=verify-full'

var sharedEnv = concat(
  [
    { name: 'NODE_ENV', value: 'production' }
    { name: 'DATA_SOURCE', value: dataSource }
    { name: 'DATA_STORE', value: 'postgres' }
    { name: 'DATABASE_AUTH', value: 'entra' }
    { name: 'REDIS_URL', secretRef: 'redis-url' }
    { name: 'SERVICEBUS_NAMESPACE', value: '${bus.name}.servicebus.windows.net' }
    { name: 'BLOB_ACCOUNT_URL', value: storage.properties.primaryEndpoints.blob }
    { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appInsights.properties.ConnectionString }
    { name: 'LLM_ENABLED', value: string(llmEnabled) }
    { name: 'LLM_PROVIDER', value: 'azure-foundry' }
    { name: 'LLM_ENDPOINT', value: 'https://${ai.properties.customSubDomainName}.openai.azure.com/' }
    { name: 'LLM_ROUTER_MODEL', value: models[0].name }
    { name: 'LLM_SPECIALIST_MODEL', value: models[1].name }
    { name: 'LLM_EMBEDDING_MODEL', value: models[2].name }
    { name: 'CONTENT_SAFETY_ENDPOINT', value: ai.properties.endpoint }
    { name: 'FEATURE_KNOWLEDGE', value: 'true' }
    { name: 'FEATURE_PROACTIVE_ALERTS', value: string(proactiveAlerts) }
    { name: 'KNOWLEDGE_INDEX', value: enableAiSearch ? 'azure-search' : 'postgres' }
    { name: 'API_AUTH_MODE', value: 'entra' }
    { name: 'ENTRA_TENANT_ID', value: tenant().tenantId }
    { name: 'ENTRA_API_AUDIENCE', value: apiAppId }
    { name: 'API_PUBLIC_URL', value: gatewayUrl }
    { name: 'API_ALLOWED_ORIGINS', value: webUrl }
    { name: 'DASHBOARD_URL', value: webUrl }
    { name: 'FEATURE_FORECAST_SERVICE', value: 'true' }
    { name: 'FORECAST_SERVICE_URL', value: 'https://${names.forecast}.internal.${domain}' }
  ],
  enableAiSearch ? [{ name: 'AZURE_SEARCH_ENDPOINT', value: 'https://srch-${token}.search.windows.net' }] : [],
  map(items(appSettings), setting => { name: setting.key, value: string(setting.value) }),
  map(items(secretSettings), setting => { name: setting.key, secretRef: toLower(replace(setting.key, '_', '-')) })
)

func appEnv(service string, clientId string, user string, host string, port string) array => [
  { name: 'OTEL_SERVICE_NAME', value: service }
  { name: 'AZURE_CLIENT_ID', value: clientId }
  { name: 'DATABASE_URL', value: databaseUrl(user, host) }
  { name: 'PORT', value: port }
]

var appDataIdentityNames = map(['api', 'mcp', 'bot', 'worker'], name => 'id-${name}-${token}')

module apiApp 'app.bicep' = {
  name: 'app-planning-api'
  params: {
    name: names.api
    serviceName: 'planning-api'
    location: location
    tags: tags
    environmentId: environment.id
    registryServer: registry.properties.loginServer
    identityIds: [identities[0].id]
    targetPort: 8090
    external: true
    probePath: '/v1/health'
    minReplicas: isProd ? 2 : 1
    maxReplicas: isProd ? 10 : 3
    keyVaultUri: keyVaultUri
    keyVaultSecrets: keyVaultSecretNames
    exists: exists['planning-api']
    env: concat(sharedEnv, appEnv('planning-api', identities[0].properties.clientId, identities[0].name, postgresHost, '8090'), [
      { name: 'API_PORT', value: '8090' }
    ])
  }
  dependsOn: [secretsUser, acrPull, settingSecrets, redisUrl, postgresAdmin, blobContributor]
}

module mcpApp 'app.bicep' = {
  name: 'app-mcp-server'
  params: {
    name: names.mcp
    serviceName: 'mcp-server'
    location: location
    tags: tags
    environmentId: environment.id
    registryServer: registry.properties.loginServer
    identityIds: [identities[1].id]
    targetPort: 8091
    external: true
    probePath: '/healthz'
    args: ['node', '--import', './dist/instrumentation.js', 'dist/index.js', '--http']
    keyVaultUri: keyVaultUri
    keyVaultSecrets: keyVaultSecretNames
    exists: exists['mcp-server']
    env: concat(sharedEnv, appEnv('mcp-server', identities[1].properties.clientId, identities[1].name, postgresHost, '8091'), [
      { name: 'MCP_PORT', value: '8091' }
    ])
  }
  dependsOn: [secretsUser, acrPull, settingSecrets, redisUrl, postgresAdmin]
}

module botApp 'app.bicep' = {
  name: 'app-teams-bot'
  params: {
    name: names.bot
    serviceName: 'teams-bot'
    location: location
    tags: tags
    environmentId: environment.id
    registryServer: registry.properties.loginServer
    identityIds: [identities[2].id]
    targetPort: 3978
    external: true
    probePath: '/'
    keyVaultUri: keyVaultUri
    keyVaultSecrets: keyVaultSecretNames
    exists: exists['teams-bot']
    env: concat(sharedEnv, appEnv('teams-bot', identities[2].properties.clientId, identities[2].name, postgresHost, '3978'), [
      // The bot authenticates to Bot Framework with its managed identity (no client secret).
      { name: 'CLIENT_ID', value: identities[2].properties.clientId }
      { name: 'TENANT_ID', value: tenant().tenantId }
      { name: 'MANAGED_IDENTITY_CLIENT_ID', value: identities[2].properties.clientId }
      { name: 'TEAMS_SKIP_AUTH', value: 'false' }
    ])
  }
  dependsOn: [secretsUser, acrPull, settingSecrets, redisUrl, postgresAdmin, blobContributor, botBusReceiver, subscriptionRules]
}

module workerApp 'app.bicep' = {
  name: 'app-sync-worker'
  params: {
    name: names.worker
    serviceName: 'sync-worker'
    location: location
    tags: tags
    environmentId: environment.id
    registryServer: registry.properties.loginServer
    identityIds: [identities[3].id]
    targetPort: 8081
    external: true
    probePath: '/healthz'
    // Timers (reconcile, outbox, audit export) assume a single replica.
    minReplicas: 1
    maxReplicas: 1
    keyVaultUri: keyVaultUri
    keyVaultSecrets: keyVaultSecretNames
    exists: exists['sync-worker']
    env: concat(sharedEnv, appEnv('sync-worker', identities[3].properties.clientId, identities[3].name, postgresHost, '8081'), [
      { name: 'SYNC_WORKER_PORT', value: '8081' }
    ])
  }
  dependsOn: [secretsUser, acrPull, settingSecrets, redisUrl, postgresAdmin, blobContributor, busRoles, subscriptionRules]
}

module forecastApp 'app.bicep' = {
  name: 'app-forecast-service'
  params: {
    name: names.forecast
    serviceName: 'forecast-service'
    location: location
    tags: tags
    environmentId: environment.id
    registryServer: registry.properties.loginServer
    identityIds: [identities[5].id]
    targetPort: 8080
    external: false
    probePath: '/healthz'
    exists: exists['forecast-service']
  }
  dependsOn: [acrPull]
}

module webApp 'app.bicep' = {
  name: 'app-web'
  params: {
    name: names.web
    serviceName: 'web'
    location: location
    tags: tags
    environmentId: environment.id
    registryServer: registry.properties.loginServer
    identityIds: [identities[5].id]
    targetPort: 8080
    external: true
    probePath: '/healthz'
    exists: exists.web
    env: [{ name: 'API_UPSTREAM', value: apiUrl }]
  }
  dependsOn: [acrPull]
}

// Runs node dist/migrate.js from the planning-api image (CD updates the image, then starts an execution).
resource migrationJob 'Microsoft.App/jobs@2024-03-01' = {
  name: 'job-migrate-${token}'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identities[4].id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 900
      replicaRetryLimit: 1
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      registries: [{ server: registry.properties.loginServer, identity: identities[4].id }]
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: apiApp.outputs.image
          args: ['node', 'dist/migrate.js']
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'DATA_STORE', value: 'postgres' }
            { name: 'DATABASE_AUTH', value: 'entra' }
            { name: 'DATABASE_URL', value: databaseUrl(identities[4].name, postgresHost) }
            { name: 'DATABASE_APP_ROLES', value: join(appDataIdentityNames, ',') }
            { name: 'AZURE_CLIENT_ID', value: identities[4].properties.clientId }
            { name: 'API_AUTH_MODE', value: 'entra' }
            { name: 'ENTRA_TENANT_ID', value: tenant().tenantId }
            { name: 'ENTRA_API_AUDIENCE', value: apiAppId }
          ]
        }
      ]
    }
  }
  dependsOn: [acrPull, postgresAdmin]
}

// ---------- Teams bot channel ----------
resource bot 'Microsoft.BotService/botServices@2022-09-15' = {
  name: 'bot-${token}'
  location: 'global'
  tags: tags
  sku: { name: isProd ? 'S1' : 'F0' }
  kind: 'azurebot'
  properties: {
    displayName: 'Capacity Planner'
    endpoint: 'https://${names.bot}.${domain}/api/messages'
    msaAppId: identities[2].properties.clientId
    msaAppType: 'UserAssignedMSI'
    msaAppMSIResourceId: identities[2].id
    msaAppTenantId: tenant().tenantId
  }
}

resource teamsChannel 'Microsoft.BotService/botServices/channels@2022-09-15' = {
  parent: bot
  name: 'MsTeamsChannel'
  location: 'global'
  properties: {
    channelName: 'MsTeamsChannel'
    properties: { isEnabled: true }
  }
}

// ---------- API gateway ----------
resource apim 'Microsoft.ApiManagement/service@2023-09-01-preview' = if (enableApim) {
  name: apimName
  location: location
  tags: tags
  sku: { name: 'BasicV2', capacity: 1 }
  properties: {
    publisherEmail: apimPublisherEmail
    publisherName: 'Capacity Planner'
  }
}

resource plannerApi 'Microsoft.ApiManagement/service/apis@2023-09-01-preview' = if (enableApim) {
  parent: apim
  name: 'planner'
  properties: {
    displayName: 'Capacity Planner API'
    path: 'planner'
    protocols: ['https']
    serviceUrl: apiUrl
    subscriptionRequired: false
  }
}

resource plannerOperations 'Microsoft.ApiManagement/service/apis/operations@2023-09-01-preview' = [
  for method in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']: if (enableApim) {
    parent: plannerApi
    name: toLower(method)
    properties: {
      displayName: '${method} /*'
      method: method
      urlTemplate: '/*'
    }
  }
]

resource plannerPolicy 'Microsoft.ApiManagement/service/apis/policies@2023-09-01-preview' = if (enableApim) {
  parent: plannerApi
  name: 'policy'
  properties: {
    format: 'rawxml'
    value: replace(replace(loadTextContent('apim-policy.xml'), '{tenantId}', tenant().tenantId), '{apiAppId}', apiAppId)
  }
}

output registryEndpoint string = registry.properties.loginServer
output registryName string = registry.name
output keyVaultName string = vault.name
output migrationJobName string = migrationJob.name
output appNames string = join(
  [
    'planning-api=${names.api}'
    'mcp-server=${names.mcp}'
    'teams-bot=${names.bot}'
    'sync-worker=${names.worker}'
    'forecast-service=${names.forecast}'
    'web=${names.web}'
  ],
  ','
)
output apiUrl string = apiUrl
output webUrl string = webUrl
output mcpUrl string = 'https://${names.mcp}.${domain}/mcp'
output gatewayUrl string = gatewayUrl
output botId string = identities[2].properties.clientId
output botEndpoint string = bot.properties.endpoint
