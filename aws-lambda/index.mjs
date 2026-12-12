import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const smClient = new SecretsManagerClient({});

export const handler = async (event) => {
  const secretResponse = await smClient.send(
    new GetSecretValueCommand({ SecretId: process.env.SECRET_ARN })
  );
  const { AZURE_API_URL, WEBHOOK_SECRET } = JSON.parse(secretResponse.SecretString);

  for (const record of event.Records) {
    const s3Key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const fileSize = record.s3.object.size;

    const response = await fetch(`${AZURE_API_URL}/api/webhook/s3-uploaded`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': WEBHOOK_SECRET
      },
      body: JSON.stringify({ s3Key, fileSize })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Azure API hatasi (${response.status}): ${errText}`);
    }
  }

  return { statusCode: 200, body: 'Processed' };
};