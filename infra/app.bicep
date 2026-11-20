@description('Container app name.')
param name string
@description('azd service name (azd-service-name tag) and container name.')
param serviceName string
param location string
param tags object
param environmentId string
param registryServer string
@description('User-assigned identities: the first runs the app (AZURE_CLIENT_ID); all can pull from the registry.')
param identityIds array
param targetPort int
param external bool
param env array = []
@description('Key Vault secret names; each becomes a container secret of the same name (reference with secretRef).')
param keyVaultSecrets array = []
param keyVaultUri string = ''
param args array = []
param probePath string = '/'
param minReplicas int = 1
param maxReplicas int = 3
param cpu string = '0.5'
param memory string = '1Gi'
@description('True when the app already exists: keep its current image instead of the bootstrap placeholder.')
param exists bool = false

resource existingApp 'Microsoft.App/containerApps@2024-03-01' existing = if (exists) {
  name: name
}

// Before the first image push the app runs a public placeholder; probes start once the real image is deployed.
var image = exists ? existingApp!.properties.template.containers[0].image : 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
var secrets = [for secret in keyVaultSecrets: { name: secret, keyVaultUrl: '${keyVaultUri}secrets/${secret}', identity: identityIds[0] }]

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: name
  location: location
  tags: union(tags, { 'azd-service-name': serviceName })
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: toObject(identityIds, id => id, id => {})
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: external
        targetPort: targetPort
        transport: 'auto'
        allowInsecure: false
      }
      registries: [{ server: registryServer, identity: identityIds[0] }]
      secrets: secrets
    }
    template: {
      containers: [
        {
          name: serviceName
          image: image
          args: empty(args) ? null : args
          env: env
          resources: { cpu: json(cpu), memory: memory }
          probes: exists
            ? [
                { type: 'Liveness', httpGet: { path: probePath, port: targetPort }, periodSeconds: 30, failureThreshold: 3 }
                { type: 'Readiness', httpGet: { path: probePath, port: targetPort }, periodSeconds: 10, failureThreshold: 3 }
              ]
            : []
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [{ name: 'http', http: { metadata: { concurrentRequests: '50' } } }]
      }
    }
  }
}

output name string = app.name
output fqdn string = app.properties.configuration.ingress.fqdn
output image string = image
