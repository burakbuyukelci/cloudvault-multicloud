terraform {
  required_version = ">= 1.6.0"
  backend "azurerm" {
    key = "aws.tfstate"
  }
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.60"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.5"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  type    = string
  default = "eu-central-1"
}

variable "azure_api_url" {
  type    = string
  default = "https://placeholder.azurewebsites.net"
}

resource "random_id" "suffix" {
  byte_length = 4
}

resource "random_password" "webhook_secret" {
  length  = 32
  special = false
}

# 1. Private S3 Bucket
resource "aws_s3_bucket" "uploads" {
  bucket        = "cloudvault-uploads-${random_id.suffix.hex}"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "uploads_block" {
  bucket                  = aws_s3_bucket.uploads.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_cors_configuration" "uploads_cors" {
  bucket = aws_s3_bucket.uploads.id
  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["PUT", "GET", "HEAD"]
    allowed_origins = ["*"]
    max_age_seconds = 3000
  }
}

# 2. Azure Backend icin kisitli S3 IAM Kullanicisi
resource "aws_iam_user" "azure_signer" {
  name = "cloudvault-s3-signer-${random_id.suffix.hex}"
}

resource "aws_iam_access_key" "azure_signer_key" {
  user = aws_iam_user.azure_signer.name
}

resource "aws_iam_user_policy" "azure_signer_policy" {
  name = "s3-upload-signer"
  user = aws_iam_user.azure_signer.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["s3:PutObject", "s3:GetObject"]
      Resource = "${aws_s3_bucket.uploads.arn}/*"
    }]
  })
}

# 3. AWS Secrets Manager
resource "aws_secretsmanager_secret" "app_secret" {
  name                    = "cloudvault-secrets-${random_id.suffix.hex}"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "app_secret_val" {
  secret_id = aws_secretsmanager_secret.app_secret.id
  secret_string = jsonencode({
    AZURE_API_URL  = var.azure_api_url
    WEBHOOK_SECRET = random_password.webhook_secret.result
  })
}

# 4. AWS Lambda (S3 Event-Triggered Serverless Function)
data "archive_file" "lambda_zip" {
  type        = "zip"
  source_dir  = "${path.module}/../../aws-lambda"
  output_path = "${path.module}/lambda.zip"
}

resource "aws_iam_role" "lambda_role" {
  name = "cloudvault-lambda-role-${random_id.suffix.hex}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "lambda_logs" {
  role       = aws_iam_role.lambda_role.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "lambda_secret_read" {
  name = "read-secrets-manager"
  role = aws_iam_role.lambda_role.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = aws_secretsmanager_secret.app_secret.arn
    }]
  })
}

resource "aws_lambda_function" "processor" {
  filename         = data.archive_file.lambda_zip.output_path
  function_name    = "cloudvault-s3-processor-${random_id.suffix.hex}"
  role             = aws_iam_role.lambda_role.arn
  handler          = "index.handler"
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
  runtime          = "nodejs20.x"
  timeout          = 15

  environment {
    variables = {
      SECRET_ARN = aws_secretsmanager_secret.app_secret.arn
    }
  }
}

resource "aws_lambda_permission" "allow_s3" {
  statement_id  = "AllowS3Invoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.processor.function_name
  principal     = "s3.amazonaws.com"
  source_arn    = aws_s3_bucket.uploads.arn
}

resource "aws_s3_bucket_notification" "bucket_trigger" {
  bucket = aws_s3_bucket.uploads.id
  lambda_function {
    lambda_function_arn = aws_lambda_function.processor.arn
    events              = ["s3:ObjectCreated:*"]
  }
  depends_on = [aws_lambda_permission.allow_s3]
}

output "s3_bucket_name" { value = aws_s3_bucket.uploads.bucket }
output "aws_region" { value = var.aws_region }
output "aws_access_key_id" {
  value     = aws_iam_access_key.azure_signer_key.id
  sensitive = true
}
output "aws_secret_access_key" {
  value     = aws_iam_access_key.azure_signer_key.secret
  sensitive = true
}
output "webhook_secret" {
  value     = random_password.webhook_secret.result
  sensitive = true
}