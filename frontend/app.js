const CONFIG = {
  clientId: 'fcebdb76-b057-49af-9b5d-9602cfb2d135',
  tenantId: 'd3771dfb-99d3-48ad-8a61-e20bc5760e50',
  apiBaseUrl: 'https://api-cloudvault-6803f0.azurewebsites.net'
};

const msalInstance = new msal.PublicClientApplication({
  auth: {
    clientId: CONFIG.clientId,
    authority: 'https://login.microsoftonline.com/common',
    redirectUri: window.location.origin
  }
});

let currentAccount = null;

async function initMsal() {
  await msalInstance.initialize();
  const accounts = msalInstance.getAllAccounts();
  if (accounts.length > 0) {
    currentAccount = accounts[0];
    showLoggedInUI();
  }
}

async function signIn() {
  try {
    const response = await msalInstance.loginPopup({
      scopes: ['openid', 'profile', 'email']
    });
    currentAccount = response.account;
    showLoggedInUI();
  } catch (err) {
    alert('Giriş hatası: ' + err.message);
  }
}

function signOut() {
  msalInstance.logoutPopup();
}

async function getAccessToken() {
  const response = await msalInstance.acquireTokenSilent({
    scopes: ['openid', 'profile', 'email'],
    account: currentAccount
  });
  return response.idToken;
}

function showLoggedInUI() {
  document.getElementById('authSection').style.display = 'none';
  document.getElementById('userSection').style.display = 'block';
  document.getElementById('appSection').style.display = 'block';
  document.getElementById('userEmail').innerText = currentAccount.username;
  loadItems();
}

async function loadItems() {
  try {
    const token = await getAccessToken();
    const res = await fetch(`${CONFIG.apiBaseUrl}/api/items`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const items = await res.json();
    const listEl = document.getElementById('itemsList');

    if (!items.length) {
      listEl.innerHTML = '<p class="muted">Henüz yüklenmiş dosya yok.</p>';
      return;
    }

    listEl.innerHTML = items.map(item => {
      const isDone = item.status && item.status.includes('ISLENDI');
      return `
        <div class="item">
          <div>
            <strong>${item.title}</strong><br/>
            <span class="muted">${item.fileName} (${item.fileSize || 0} byte)</span>
          </div>
          <span class="badge ${isDone ? 'done' : ''}">${item.status}</span>
        </div>
      `;
    }).join('');
  } catch (err) {
    console.error('Liste hatası:', err);
  }
}

async function uploadFile() {
  const title = document.getElementById('titleInput').value.trim();
  const fileInput = document.getElementById('fileInput');
  const file = fileInput.files[0];
  const statusBox = document.getElementById('statusBox');

  if (!title || !file) {
    alert('Lütfen başlık girin ve bir dosya seçin.');
    return;
  }

  try {
    statusBox.innerText = '1/3 Azure API üzerinden AWS S3 yükleme izni alınıyor...';
    const token = await getAccessToken();

    const urlRes = await fetch(`${CONFIG.apiBaseUrl}/api/items/upload-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        title,
        fileName: file.name,
        contentType: file.type || 'application/octet-stream'
      })
    });

    const data = await urlRes.json();
    if (!urlRes.ok) throw new Error(data.error || 'Upload URL alinamadi');

    statusBox.innerText = '2/3 Dosya doğrudan AWS S3 Private Bucket üzerine yükleniyor...';
    const s3Res = await fetch(data.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file
    });

    if (!s3Res.ok) throw new Error('S3 yüklemesi başarısız oldu.');

    if (typeof gtag === 'function') {
      gtag('event', 'upload_item', {
        file_name: file.name,
        file_size: file.size
      });
    }

    statusBox.innerText = '3/3 Yüklendi! AWS Lambda tetiklendi, 3 saniye içinde durum güncellenecek...';
    document.getElementById('titleInput').value = '';
    fileInput.value = '';

    await loadItems();
    setTimeout(loadItems, 3500);
  } catch (err) {
    statusBox.innerText = 'Hata: ' + err.message;
  }
}

initMsal();