# CloudVault - Multi-Cloud Serverless File Vault (Azure + AWS)

A secure multi-cloud serverless web application built across **Microsoft Azure** and **Amazon Web Services (AWS)**.

- **Live Application:** https://yellow-meadow-09539070f.4.azurestaticapps.net
- **Demo Video:** [Watch Demo Video](https://www.youtube.com/watch?v=MHlpuSl_S-c)

## Architecture Diagram

```mermaid
flowchart LR
    User[Browser SPA + GA4] -->|Entra ID Login| Entra[Microsoft Entra ID]
    User -->|Bearer JWT| API[Azure App Service Node.js]
    API -->|Read Secrets| KV[Azure Key Vault]
    API -->|Metadata CRUD| Cosmos[(Azure Cosmos DB)]
    API -->|Pre-Signed URL| User
    User -->|Direct S3 Upload| S3[(AWS S3 Private Bucket)]
    S3 -->|ObjectCreated Event| Lambda[AWS Lambda]
    Lambda -->|Read Webhook Secret| SM[AWS Secrets Manager]
    Lambda -->|POST /api/webhook/s3-uploaded| API
```

## Cloud Components and Design Rationale

| Component | Cloud Provider | Service Used | Why This Cloud / Service |
| :--- | :--- | :--- | :--- |
| Frontend Web App | Azure | Azure Static Web Apps (Free) | Global static hosting with built-in HTTPS and zero idle cost |
| Backend REST API | Azure | Azure App Service (Linux F1) | Validates Entra ID JWT tokens and issues short-lived S3 pre-signed URLs |
| Database | Azure | Azure Cosmos DB (Free Tier) | Serverless NoSQL storage for file metadata and processing status |
| Authentication | Azure | Microsoft Entra ID (SPA) | Industry-standard OIDC/OAuth2 login supporting personal and organizational accounts |
| Secret Management | Azure and AWS | Azure Key Vault + AWS Secrets Manager | Zero secrets in code or repo; runtime retrieval via Managed Identity and IAM |
| Object Storage | AWS | Amazon S3 (Private Bucket, eu-north-1) | Durable private storage with direct browser upload via pre-signed URLs |
| Event Function | AWS | AWS Lambda (Node.js 20) | Triggered automatically on S3 ObjectCreated events to notify Azure API |
| Web Analytics | Google | Google Analytics 4 (G-LDM0TBQYZE) | Tracks page views and custom upload_item events in real time |
| IaC and CI/CD | GitHub + Azure + AWS | Terraform + GitHub Actions (OIDC) | Passwordless OIDC deployments with remote state in Azure Blob Storage |

## Manual Steps and Justifications

All cloud infrastructure is provisioned via Terraform under `infra/aws` and `infra/azure`. The following steps were performed manually and are documented as required:

1. **Microsoft Entra ID App Registration (CloudVault-Auth):** Registered via Azure CLI/Portal with sign-in audience `AzureADandPersonalMicrosoftAccount` and SPA redirect URI `https://yellow-meadow-09539070f.4.azurestaticapps.net` so users can sign in with standard Microsoft accounts.
2. **App Service Region Selection (westus2):** The student subscription had 0 quota for App Service Plan F1 in `eastus2`. Therefore, `azurerm_service_plan` and `azurerm_linux_web_app` were deployed to `westus2` where F1 quota was available, while Cosmos DB, Key Vault, and Static Web App remained in `eastus2`.
3. **Billing Budget Alerts ($5 USD):** Configured a $5.00 monthly budget alert (`CloudVault-5USD-Budget`) on both Azure and AWS before provisioning resources.

## How to Deploy

1. Fork or clone the repository and configure OIDC federated credentials on Azure and AWS.
2. Add required repository secrets in GitHub Settings (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AWS_ROLE_ARN`, `TF_STATE_RG`, `TF_STATE_SA`, `ENTRA_APP_CLIENT_ID`).
3. Open a Pull Request to `main` to run syntax checks and `terraform plan`.
4. Merge to `main` to run `terraform apply` for AWS and Azure and deploy backend and frontend packages.
5. Run `terraform destroy` in `infra/azure` and `infra/aws` after testing to avoid ongoing charges.

## Cost Estimate and Actual Cost Proof

- **Estimated Monthly Cost:** ~$0.00 - $0.50 USD (all core services run on Free Tiers / Pay-Per-Use, well below the $30 USD project limit).
- **Budget Alert:** $5.00 USD configured on both Azure and AWS.

### Proof Screenshots

![Proof](docs/app-working.png)
![Proof](docs/aws-cost.png)
![Proof](docs/aws-s3.png)
![Proof](docs/azure-cost.png)
![Proof](docs/azure-resources.png)

## Team Contribution

- **Burak Buyukelci (20220808071):** Sole developer - designed multi-cloud architecture, implemented frontend (MSAL auth + GA4 custom events), backend API, AWS Lambda webhook processor, Terraform IaC stacks (Azure and AWS), GitHub Actions OIDC pipelines, and end-to-end verification.
