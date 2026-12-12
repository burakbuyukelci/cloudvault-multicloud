# CloudVault - Multi-Cloud Web Application (Azure + AWS)

## Architecture Overview
- **Frontend:** Azure Static Web Apps (HTML/JS + MSAL.js + Google Analytics 4)
- **Authentication:** Microsoft Entra ID (JWT verified on backend via JWKS)
- **Backend API:** Azure App Service (Node.js / Express, Free F1 tier)
- **Database:** Azure Cosmos DB (NoSQL, Free tier)
- **Object Storage:** AWS S3 (Private bucket, Pre-signed PUT URLs)
- **Serverless Function:** AWS Lambda (Triggered automatically by S3 `ObjectCreated` event)
- **Secrets Management:** Azure Key Vault (Managed Identity) & AWS Secrets Manager
- **IaC & CI/CD:** Terraform with Azure Blob remote state + GitHub Actions (OIDC)

## Manually Created Resources (Justified)
1. **Azure Storage Account & `tfstate` Blob Container:** Required beforehand to store Terraform remote state (`azure.tfstate` and `aws.tfstate`).
2. **Microsoft Entra ID App Registration:** Tenant-level identity registration configured with SPA redirect URI after Static Web App provisioning.
3. **GitHub OIDC Federated Credentials / IAM Role:** Required to authenticate GitHub Actions to Azure and AWS without static secrets.
4. **Google Analytics 4 Property:** External SaaS analytics property (`G-XXXXXXXXXX`).