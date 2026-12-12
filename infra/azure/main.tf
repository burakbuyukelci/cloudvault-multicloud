terraform {
  required_version = ">= 1.6.0"
  backend "azurerm" {
    key = "azure.tfstate"
  }
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 3.116.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "azurerm" {
  features {
    key_vault {
      purge_soft_delete_on_destroy    = true
      recover_soft_deleted_key_vaults = true
    }
  }
}

data "azurerm_client_config" "current" {}

variable "location" {
  type    = string
  default = "westeurope"
}

variable "entra_client_id" { type = string }
variable "entra_tenant_id" { type = string }
variable "aws_region" { type = string }
variable "aws_s3_bucket" { type = string }
variable "aws_access_key_id" {
  type      = string
  sensitive = true
}
variable "aws_secret_access_key" {
  type      = string
  sensitive = true
}
variable "webhook_secret" {
  type      = string
  sensitive = true
}

resource "random_id" "suffix" {
  byte_length = 3
}

resource "azurerm_resource_group" "rg" {
  name     = "rg-cloudvault-${random_id.suffix.hex}"
  location = var.location
}

# 1. Azure Cosmos DB (Free Tier)
resource "azurerm_cosmosdb_account" "cosmos" {
  name                = "cosmos-cv-${random_id.suffix.hex}"
  location            = azurerm_resource_group.rg.location
  resource_group_name = azurerm_resource_group.rg.name
  offer_type          = "Standard"
  kind                = "GlobalDocumentDB"
  enable_free_tier    = true

  consistency_policy {
    consistency_level = "Session"
  }

  geo_location {
    location          = azurerm_resource_group.rg.location
    failover_priority = 0
  }
}

resource "azurerm_cosmosdb_sql_database" "db" {
  name                = "cloudvault"
  resource_group_name = azurerm_resource_group.rg.name
  account_name        = azurerm_cosmosdb_account.cosmos.name
}

resource "azurerm_cosmosdb_sql_container" "items" {
  name                = "items"
  resource_group_name = azurerm_resource_group.rg.name
  account_name        = azurerm_cosmosdb_account.cosmos.name
  database_name       = azurerm_cosmosdb_sql_database.db.name
  partition_key_path  = "/userId"
}

# 2. Azure App Service (Free F1)
resource "azurerm_service_plan" "plan" {
  name                = "asp-cloudvault-${random_id.suffix.hex}"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  os_type             = "Linux"
  sku_name            = "F1"
}

# 3. Azure Key Vault
resource "azurerm_key_vault" "kv" {
  name                        = "kv-cv-${random_id.suffix.hex}"
  location                    = azurerm_resource_group.rg.location
  resource_group_name         = azurerm_resource_group.rg.name
  tenant_id                   = data.azurerm_client_config.current.tenant_id
  sku_name                    = "standard"
  soft_delete_retention_days  = 7
  purge_protection_enabled    = false
  enable_rbac_authorization   = false
}

resource "azurerm_key_vault_access_policy" "deployer" {
  key_vault_id       = azurerm_key_vault.kv.id
  tenant_id          = data.azurerm_client_config.current.tenant_id
  object_id          = data.azurerm_client_config.current.object_id
  secret_permissions = ["Get", "List", "Set", "Delete", "Purge"]
}

resource "azurerm_linux_web_app" "api" {
  name                = "api-cloudvault-${random_id.suffix.hex}"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  service_plan_id     = azurerm_service_plan.plan.id

  identity {
    type = "SystemAssigned"
  }

  site_config {
    always_on = false
    application_stack {
      node_version = "20-lts"
    }
  }

  app_settings = {
    KEY_VAULT_URI            = azurerm_key_vault.kv.vault_uri
    COSMOS_ENDPOINT          = azurerm_cosmosdb_account.cosmos.endpoint
    AZURE_CLIENT_ID          = var.entra_client_id
    AZURE_TENANT_ID          = var.entra_tenant_id
    AWS_REGION               = var.aws_region
    AWS_S3_BUCKET            = var.aws_s3_bucket
    WEBSITE_RUN_FROM_PACKAGE = "1"
  }
}

resource "azurerm_key_vault_access_policy" "webapp_policy" {
  key_vault_id       = azurerm_key_vault.kv.id
  tenant_id          = data.azurerm_client_config.current.tenant_id
  object_id          = azurerm_linux_web_app.api.identity[0].principal_id
  secret_permissions = ["Get", "List"]
}

resource "azurerm_key_vault_secret" "cosmos_key" {
  name         = "COSMOS-KEY"
  value        = azurerm_cosmosdb_account.cosmos.primary_key
  key_vault_id = azurerm_key_vault.kv.id
  depends_on   = [azurerm_key_vault_access_policy.deployer]
}

resource "azurerm_key_vault_secret" "aws_id" {
  name         = "AWS-ACCESS-KEY-ID"
  value        = var.aws_access_key_id
  key_vault_id = azurerm_key_vault.kv.id
  depends_on   = [azurerm_key_vault_access_policy.deployer]
}

resource "azurerm_key_vault_secret" "aws_secret" {
  name         = "AWS-SECRET-ACCESS-KEY"
  value        = var.aws_secret_access_key
  key_vault_id = azurerm_key_vault.kv.id
  depends_on   = [azurerm_key_vault_access_policy.deployer]
}

resource "azurerm_key_vault_secret" "webhook_sec" {
  name         = "WEBHOOK-SECRET"
  value        = var.webhook_secret
  key_vault_id = azurerm_key_vault.kv.id
  depends_on   = [azurerm_key_vault_access_policy.deployer]
}

# 4. Azure Static Web Apps (Free)
resource "azurerm_static_web_app" "web" {
  name                = "swa-cloudvault-${random_id.suffix.hex}"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  sku_tier            = "Free"
  sku_size            = "Free"
}

output "app_service_name" { value = azurerm_linux_web_app.api.name }
output "app_service_url" { value = "https://${azurerm_linux_web_app.api.default_hostname}" }
output "static_web_app_url" { value = "https://${azurerm_static_web_app.web.default_host_name}" }
output "static_web_app_token" {
  value     = azurerm_static_web_app.web.api_key
  sensitive = true
}