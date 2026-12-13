const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const jwksClient = require('jwks-rsa');
const { DefaultAzureCredential } = require('@azure/identity');
const { SecretClient } = require('@azure/keyvault-secrets');
const { CosmosClient } = require('@azure/cosmos');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const app = express();
app.use(cors());
app.use(express.json());

let cosmosContainer = null;
let s3Client = null;
let runtimeSecrets = {
  cosmosKey: '',
  awsAccessKeyId: '',
  awsSecretAccessKey: '',
  webhookSecret: ''
};

async function initServices() {
  try {
    if (process.env.KEY_VAULT_URI) {
      const credential = new DefaultAzureCredential();
      const kvClient = new SecretClient(process.env.KEY_VAULT_URI, credential);

      const [cosmosSec, awsIdSec, awsSecretSec, webhookSec] = await Promise.all([
        kvClient.getSecret('COSMOS-KEY'),
        kvClient.getSecret('AWS-ACCESS-KEY-ID'),
        kvClient.getSecret('AWS-SECRET-ACCESS-KEY'),
        kvClient.getSecret('WEBHOOK-SECRET')
      ]);

      runtimeSecrets.cosmosKey = cosmosSec.value;
      runtimeSecrets.awsAccessKeyId = awsIdSec.value;
      runtimeSecrets.awsSecretAccessKey = awsSecretSec.value;
      runtimeSecrets.webhookSecret = webhookSec.value;
      console.log('Azure Key Vault secretlari yuklendi.');
    }

    if (process.env.COSMOS_ENDPOINT && runtimeSecrets.cosmosKey) {
      const cosmos = new CosmosClient({
        endpoint: process.env.COSMOS_ENDPOINT,
        key: runtimeSecrets.cosmosKey
      });
      cosmosContainer = cosmos.database('cloudvault').container('items');
      console.log('Cosmos DB baglantisi hazir.');
    }

    if (process.env.AWS_REGION && runtimeSecrets.awsAccessKeyId) {
      s3Client = new S3Client({
        region: process.env.AWS_REGION,
        credentials: {
          accessKeyId: runtimeSecrets.awsAccessKeyId,
          secretAccessKey: runtimeSecrets.awsSecretAccessKey
        }
      });
      console.log('AWS S3 istemcisi hazir.');
    }
  } catch (err) {
    console.error('Servis baslatma hatasi:', err.message);
  }
}

const jwks = jwksClient({
  jwksUri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys'
});

function getSigningKey(header, callback) {
  jwks.getSigningKey(header.kid, (err, key) => {
    if (err) return callback(err);
    callback(null, key.getPublicKey());
  });
}

function verifyEntraToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token eksik' });
  }

  const token = authHeader.split(' ')[1];
  const clientId = process.env.ENTRA_CLIENT_ID;
  const tenantId = process.env.AZURE_TENANT_ID;
  const msaTenant = '9188040d-6c67-4c5b-b112-36a304b66dad';

  jwt.verify(
    token,
    getSigningKey,
    {
      audience: clientId,
      issuer: [
        `https://login.microsoftonline.com/${tenantId}/v2.0`,
        `https://login.microsoftonline.com/${msaTenant}/v2.0`
      ]
    },
    (err, decoded) => {
      if (err) {
        return res.status(403).json({ error: 'Gecersiz Entra ID token', details: err.message });
      }
      req.user = {
        id: decoded.oid || decoded.sub,
        email: decoded.preferred_username || decoded.email || decoded.name || 'user'
      };
      next();
    }
  );
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    cosmosConnected: Boolean(cosmosContainer),
    s3Connected: Boolean(s3Client)
  });
});

app.get('/api/items', verifyEntraToken, async (req, res) => {
  try {
    const querySpec = {
      query: 'SELECT * FROM c WHERE c.userId = @userId ORDER BY c.createdAt DESC',
      parameters: [{ name: '@userId', value: req.user.id }]
    };
    const { resources } = await cosmosContainer.items.query(querySpec).fetchAll();
    res.json(resources);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/items/upload-url', verifyEntraToken, async (req, res) => {
  try {
    const { title, fileName, contentType } = req.body;
    if (!title || !fileName) {
      return res.status(400).json({ error: 'Baslik ve dosya adi zorunludur.' });
    }

    const itemId = crypto.randomUUID();
    const safeFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const s3Key = `${req.user.id}/${itemId}-${safeFileName}`;

    const command = new PutObjectCommand({
      Bucket: process.env.AWS_S3_BUCKET,
      Key: s3Key,
      ContentType: contentType || 'application/octet-stream'
    });

    const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 300 });

    const newItem = {
      id: itemId,
      userId: req.user.id,
      userEmail: req.user.email,
      title,
      fileName: safeFileName,
      s3Key,
      status: 'YUKLENIYOR (S3 Bekleniyor)',
      fileSize: 0,
      createdAt: new Date().toISOString()
    };

    await cosmosContainer.items.create(newItem);
    res.json({ itemId, uploadUrl, s3Key });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/webhook/s3-uploaded', async (req, res) => {
  try {
    const incomingSecret = req.headers['x-webhook-secret'];
    if (!incomingSecret || incomingSecret !== runtimeSecrets.webhookSecret) {
      return res.status(401).json({ error: 'Yetkisiz webhook istegi' });
    }

    const { s3Key, fileSize } = req.body;
    const querySpec = {
      query: 'SELECT * FROM c WHERE c.s3Key = @s3Key',
      parameters: [{ name: '@s3Key', value: s3Key }]
    };

    const { resources } = await cosmosContainer.items.query(querySpec).fetchAll();
    if (resources.length === 0) {
      return res.status(404).json({ error: 'Kayit bulunamadi' });
    }

    const item = resources[0];
    item.status = 'ISLENDI (AWS Lambda Onayli)';
    item.fileSize = fileSize;
    item.processedAt = new Date().toISOString();

    await cosmosContainer.item(item.id, item.userId).replace(item);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 8080;
initServices().then(() => {
  app.listen(PORT, () => console.log(`Backend ${PORT} portunda calisiyor...`));
});