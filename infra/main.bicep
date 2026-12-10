targetScope = 'resourceGroup'

@description('azd environment name')
param environmentName string

@description('Region for data plane (Cosmos DB / Functions / monitoring)')
param location string = resourceGroup().location

@description('Region for Static Web Apps (eastasia is closest to Japan)')
param staticWebAppLocation string = 'eastasia'

@description('Region for Microsoft Foundry. Should be a preferred region for Microsoft-Decision-1.1')
param aiLocation string = 'australiaeast'

param chatSkuName string = 'DataZoneStandard'
param chatCapacity int = 30
param decisionSkuName string = 'GlobalStandard'
param decisionCapacity int = 10

@description('Optional principal (object id) granted read-only Cosmos data access for the at-rest audit script')
param auditorPrincipalId string = ''

@description('Max AI analyses per user per UTC day')
param analyzeDailyLimit int = 30

@description('Allow plaintext photo processing by Functions and Foundry. Keep false when photos must not leave the browser in plaintext.')
param enableCloudPhotoAnalysis bool = false

@description('Monthly alert in subscription billing currency. Current subscription is USD; USD 60 is approximately JPY 9,546 at the pricing snapshot rate. This is not a spending cap.')
param monthlyBudget int = 60

@description('Email that receives budget alerts (empty = no budget resource)')
param budgetContactEmail string = ''

param budgetStartDate string = '${utcNow('yyyy-MM')}-01'

var token = toLower(uniqueString(subscription().id, resourceGroup().id, environmentName))
var tags = { 'azd-env-name': environmentName, app: 'lost-item-checker' }

// ---------- Monitoring ----------
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${token}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: 1 }
  }
}

resource appi 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-${token}'
  location: location
  kind: 'web'
  tags: tags
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    DisableLocalAuth: true
  }
}

// ---------- Cosmos DB (serverless, Entra-only) ----------
resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2024-11-15' = {
  name: 'cosmos-${token}'
  location: location
  kind: 'GlobalDocumentDB'
  tags: tags
  properties: {
    databaseAccountOfferType: 'Standard'
    locations: [ { locationName: location, failoverPriority: 0 } ]
    capabilities: [ { name: 'EnableServerless' } ]
    disableLocalAuth: true
    // Data plane reachable only through the private endpoint (also enforced by org policy).
    publicNetworkAccess: 'Disabled'
    minimalTlsVersion: 'Tls12'
    backupPolicy: {
      type: 'Periodic'
      periodicModeProperties: {
        backupIntervalInMinutes: 240
        backupRetentionIntervalInHours: 8
        backupStorageRedundancy: 'Local'
      }
    }
  }
}

resource cosmosDb 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-11-15' = {
  parent: cosmos
  name: 'lic'
  properties: { resource: { id: 'lic' } }
}

resource cosmosContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-11-15' = {
  parent: cosmosDb
  name: 'data'
  properties: {
    resource: {
      id: 'data'
      partitionKey: { paths: [ '/userId' ], kind: 'Hash' }
      // Safety net: an item without its own ttl expires 45 days after its last write.
      defaultTtl: 3888000
      indexingPolicy: {
        indexingMode: 'consistent'
        includedPaths: [ { path: '/type/?' }, { path: '/stayId/?' } ]
        excludedPaths: [ { path: '/*' } ]
      }
    }
  }
}

var cosmosDataContributor = '00000000-0000-0000-0000-000000000002'
var cosmosDataReader = '00000000-0000-0000-0000-000000000001'

resource cosmosFuncRole 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-11-15' = {
  parent: cosmos
  name: guid(cosmos.id, func.id, cosmosDataContributor)
  properties: {
    roleDefinitionId: '${cosmos.id}/sqlRoleDefinitions/${cosmosDataContributor}'
    principalId: func.identity.principalId
    scope: cosmos.id
  }
}

resource cosmosAuditorRole 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-11-15' = if (!empty(auditorPrincipalId)) {
  parent: cosmos
  name: guid(cosmos.id, auditorPrincipalId, cosmosDataReader)
  properties: {
    roleDefinitionId: '${cosmos.id}/sqlRoleDefinitions/${cosmosDataReader}'
    principalId: auditorPrincipalId
    scope: cosmos.id
  }
}

// ---------- Microsoft Foundry ----------
resource foundry 'Microsoft.CognitiveServices/accounts@2025-06-01' = {
  name: 'aif-${token}'
  location: aiLocation
  kind: 'AIServices'
  tags: tags
  sku: { name: 'S0' }
  identity: { type: 'SystemAssigned' }
  properties: {
    customSubDomainName: 'aif-${token}'
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
    allowProjectManagement: true
  }
}

resource chatDeployment 'Microsoft.CognitiveServices/accounts/deployments@2025-06-01' = {
  parent: foundry
  name: 'gpt-6.2-sol'
  sku: { name: chatSkuName, capacity: chatCapacity }
  properties: {
    model: { format: 'OpenAI', name: 'gpt-6.2-sol', version: '2026-11-17' }
    versionUpgradeOption: 'OnceNewDefaultVersionAvailable'
  }
}

resource decisionDeployment 'Microsoft.CognitiveServices/accounts/deployments@2025-06-01' = {
  parent: foundry
  name: 'decision-1-1'
  sku: { name: decisionSkuName, capacity: decisionCapacity }
  properties: {
    model: { format: 'Microsoft', name: 'Microsoft-Decision-1.1', version: '1' }
  }
  dependsOn: [ chatDeployment ]
}

var cognitiveServicesUser = 'a97b65f3-24c7-4388-baec-2e87135dc908'
resource foundryFuncRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: foundry
  name: guid(foundry.id, func.id, cognitiveServicesUser)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', cognitiveServicesUser)
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource foundryAuditorRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(auditorPrincipalId)) {
  scope: foundry
  name: guid(foundry.id, auditorPrincipalId, cognitiveServicesUser)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', cognitiveServicesUser)
    principalId: auditorPrincipalId
  }
}

// ---------- Functions (Flex Consumption, managed identity only) ----------
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'st${token}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    publicNetworkAccess: 'Disabled'
    networkAcls: { defaultAction: 'Deny', bypass: 'None' }
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

// ---------- Private networking: Functions -> Storage / Cosmos over private endpoints ----------
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-${token}'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [ '10.40.0.0/16' ] }
    subnets: [
      {
        name: 'func'
        properties: {
          addressPrefix: '10.40.1.0/24'
          delegations: [ { name: 'flex', properties: { serviceName: 'Microsoft.App/environments' } } ]
        }
      }
      {
        name: 'pe'
        properties: { addressPrefix: '10.40.2.0/24', privateEndpointNetworkPolicies: 'Disabled' }
      }
      {
        // Used only for short-lived audit containers (scripts/verify-at-rest.mjs).
        name: 'audit'
        properties: {
          addressPrefix: '10.40.3.0/24'
          delegations: [ { name: 'aci', properties: { serviceName: 'Microsoft.ContainerInstance/containerGroups' } } ]
        }
      }
    ]
  }
}

var privateLinks = [
  { name: 'blob', zone: 'privatelink.blob.${environment().suffixes.storage}', target: storage.id, group: 'blob' }
  { name: 'cosmos', zone: 'privatelink.documents.azure.com', target: cosmos.id, group: 'Sql' }
]

resource dnsZones 'Microsoft.Network/privateDnsZones@2024-06-01' = [for pl in privateLinks: {
  name: pl.zone
  location: 'global'
  tags: tags
}]

resource dnsLinks 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = [for (pl, i) in privateLinks: {
  parent: dnsZones[i]
  name: 'link-${pl.name}'
  location: 'global'
  properties: { virtualNetwork: { id: vnet.id }, registrationEnabled: false }
}]

resource privateEndpoints 'Microsoft.Network/privateEndpoints@2024-05-01' = [for pl in privateLinks: {
  name: 'pe-${pl.name}-${token}'
  location: location
  tags: tags
  properties: {
    subnet: { id: '${vnet.id}/subnets/pe' }
    privateLinkServiceConnections: [
      { name: pl.name, properties: { privateLinkServiceId: pl.target, groupIds: [ pl.group ] } }
    ]
  }
}]

resource dnsGroups 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = [for (pl, i) in privateLinks: {
  parent: privateEndpoints[i]
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [ { name: pl.name, properties: { privateDnsZoneId: dnsZones[i].id } } ]
  }
}]

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource deployContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'app-package'
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'plan-${token}'
  location: location
  tags: tags
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}

resource func 'Microsoft.Web/sites@2024-04-01' = {
  name: 'func-${token}'
  location: location
  tags: union(tags, { 'azd-service-name': 'api' })
  kind: 'functionapp,linux'
  dependsOn: [ dnsGroups, dnsLinks ]
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    virtualNetworkSubnetId: '${vnet.id}/subnets/func'
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}app-package'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 2048 }
      runtime: { name: 'node', version: '22' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'AzureWebJobsStorage__credential', value: 'managedidentity' }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appi.properties.ConnectionString }
        { name: 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING', value: 'Authorization=AAD' }
        { name: 'COSMOS_ENDPOINT', value: cosmos.properties.documentEndpoint }
        { name: 'COSMOS_DATABASE', value: 'lic' }
        { name: 'COSMOS_CONTAINER', value: 'data' }
        { name: 'FOUNDRY_ENDPOINT', value: foundry.properties.endpoint }
        { name: 'CHAT_DEPLOYMENT', value: chatDeployment.name }
        { name: 'DECISION_DEPLOYMENT', value: decisionDeployment.name }
        { name: 'ANALYZE_DAILY_LIMIT', value: string(analyzeDailyLimit) }
        { name: 'ENABLE_CLOUD_PHOTO_ANALYSIS', value: string(enableCloudPhotoAnalysis) }
        { name: 'ALLOWED_AAD_DOMAINS', value: 'microsoft.com' }
        { name: 'ALLOWED_SOCIAL_PROVIDERS', value: 'github,google,apple,twitter,facebook,line' }
      ]
    }
  }
}

var storageBlobDataOwner = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
resource funcStorageRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, func.id, storageBlobDataOwner)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataOwner)
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

var monitoringMetricsPublisher = '3913510d-42f4-4e42-8a64-420c390055eb'
resource funcAppiRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: appi
  name: guid(appi.id, func.id, monitoringMetricsPublisher)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', monitoringMetricsPublisher)
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---------- Static Web Apps (Standard: required for linked backend + custom auth) ----------
resource swa 'Microsoft.Web/staticSites@2024-04-01' = {
  name: 'swa-${token}'
  location: staticWebAppLocation
  tags: union(tags, { 'azd-service-name': 'web' })
  sku: { name: 'Standard', tier: 'Standard' }
  properties: {
    allowConfigFileUpdates: true
    stagingEnvironmentPolicy: 'Disabled'
  }
}

resource swaBackend 'Microsoft.Web/staticSites/linkedBackends@2024-04-01' = {
  parent: swa
  name: 'api'
  properties: {
    backendResourceId: func.id
    region: location
  }
}

// ---------- Budget ----------
resource budget 'Microsoft.Consumption/budgets@2023-11-01' = if (!empty(budgetContactEmail)) {
  name: 'budget-${token}'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStartDate }
    notifications: {
      actual80: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 80
        contactEmails: [ budgetContactEmail ]
        thresholdType: 'Actual'
      }
      forecast100: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        contactEmails: [ budgetContactEmail ]
        thresholdType: 'Forecasted'
      }
    }
  }
}

output AZURE_LOCATION string = location
output COSMOS_ENDPOINT string = cosmos.properties.documentEndpoint
output FOUNDRY_ENDPOINT string = foundry.properties.endpoint
output CHAT_DEPLOYMENT string = chatDeployment.name
output DECISION_DEPLOYMENT string = decisionDeployment.name
output FUNCTION_APP_NAME string = func.name
output STATIC_WEB_APP_NAME string = swa.name
output WEB_URL string = 'https://${swa.properties.defaultHostname}'
output AUDIT_SUBNET_ID string = '${vnet.id}/subnets/audit'
output COSMOS_ACCOUNT_NAME string = cosmos.name
