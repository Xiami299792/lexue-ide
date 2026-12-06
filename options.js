/* 设置页逻辑 */

const DEFAULT_ENDPOINT = 'https://ce.judge0.com';

const $provider = document.getElementById('provider');
const $endpoint = document.getElementById('endpoint');
const $endpointBox = document.getElementById('endpointBox');
const $msg = document.getElementById('msg');
const $diag = document.getElementById('diag');

function setMsg(text, kind) {
  $msg.textContent = text || '';
  $msg.className = kind || '';
}

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(res);
    });
  });
}

function syncEndpointVisibility() {
  $endpointBox.classList.toggle('hidden', $provider.value !== 'judge0');
}

/* ---------- 载入 ---------- */

chrome.storage.local.get(['provider', 'endpoint'], (data) => {
  $provider.value = (data && data.provider) || 'auto';
  $endpoint.value = (data && data.endpoint) || DEFAULT_ENDPOINT;
  syncEndpointVisibility();
});

$provider.addEventListener('change', syncEndpointVisibility);

/* ---------- 保存 ---------- */

document.getElementById('save').addEventListener('click', async () => {
  const provider = $provider.value;
  let endpoint = $endpoint.value.trim().replace(/\/+$/, '') || DEFAULT_ENDPOINT;

  if (provider === 'judge0') {
    let url;
    try {
      url = new URL(endpoint);
    } catch {
      setMsg('地址格式不对，要像 http://127.0.0.1:2358 这样', 'err');
      return;
    }

    // Chrome 的 match pattern 不能写端口，只能用「协议 + 主机名」，
    // 授权后该主机的所有端口都可用。
    const pattern = `${url.protocol}//${url.hostname}/*`;
    const has = await chrome.permissions.contains({ origins: [pattern] });
    if (!has) {
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (!granted) {
        setMsg('没有授权访问该地址，可能无法请求', 'err');
        return;
      }
    }
  }

  chrome.storage.local.set({ provider, endpoint }, () => {
    setMsg(`已保存：${provider === 'auto' ? '自动选择' : provider}${provider === 'judge0' ? ' · ' + endpoint : ''}`, 'ok');
  });
});

/* ---------- 诊断 ---------- */

document.getElementById('diagBtn').addEventListener('click', async () => {
  $diag.textContent = '正在逐个测试…';
  try {
    const res = await send({ type: 'PING' });
    if (!res || !res.ok) {
      $diag.textContent = `诊断失败：${(res && res.error) || '未知错误'}`;
      return;
    }
    $diag.innerHTML = '';
    for (const r of res.results) {
      const row = document.createElement('div');
      const name = document.createElement('span');
      name.className = 'n';
      name.textContent = r.name;
      const info = document.createElement('span');
      info.className = r.ok ? 'ok' : 'no';
      info.textContent = r.ok ? `可用 · ${r.ms}ms` : `失败 · ${r.error}`;
      row.appendChild(name);
      row.appendChild(info);
      $diag.appendChild(row);
    }
  } catch (err) {
    $diag.textContent = `诊断失败：${err.message}`;
  }
});
