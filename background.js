/**
 * 后台 Service Worker
 * ------------------------------------------------------------
 * 职责：替内容脚本请求编译服务。内容脚本里 fetch 会带页面 Origin，
 * 第三方服务不返回对应 CORS 头就会被拦；Service Worker 在
 * host_permissions 覆盖的域名上发请求不受此限制。
 *
 * 支持三个后端，可在设置里选，默认 auto（按顺序自动降级）：
 *   paiza.io   —— 实测约 1s，最快
 *   wandbox    —— 实测约 6s，稳
 *   judge0     —— 自建或可用实例，走 /submissions
 */

const DEFAULT_ENDPOINT = 'https://ce.judge0.com';

/* ---------------- 语言映射 ---------------- */
// 同一个"逻辑语言"，在不同后端有不同标识
const LANGS = {
  c: { label: 'C (GCC)', judge0: 50, paiza: 'c', wandbox: 'gcc-13.2.0-c' },
  cpp: { label: 'C++ (GCC)', judge0: 54, paiza: 'cpp', wandbox: 'gcc-13.2.0' },
  py3: { label: 'Python 3', judge0: 71, paiza: 'python3', wandbox: 'cpython-3.12.0' },
  java: { label: 'Java', judge0: 62, paiza: 'java', wandbox: 'openjdk-jdk-21+35' },
};

/* ---------------- 基础工具 ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function b64encode(str) {
  const bytes = new TextEncoder().encode(str == null ? '' : String(str));
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function b64decode(s) {
  if (!s) return '';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function fetchJSON(url, options = {}, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 可能不是 JSON */ }

    if (!res.ok) {
      const detail = data ? JSON.stringify(data).slice(0, 240) : String(text).replace(/<[^>]+>/g, ' ').slice(0, 240);
      throw new Error(`HTTP ${res.status} · ${detail.trim()}`);
    }
    if (data === null) throw new Error('返回的不是 JSON');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function getSettings() {
  const s = await chrome.storage.local.get(['provider', 'endpoint']);
  return {
    provider: s.provider || 'auto',
    endpoint: (s.endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, ''),
  };
}

/* ---------------- 后端 1：paiza.io ---------------- */

async function runPaiza({ code, langKey, stdin }) {
  const lang = LANGS[langKey] && LANGS[langKey].paiza;
  if (!lang) throw new Error(`paiza 不支持语言 ${langKey}`);

  const form = new URLSearchParams({
    source_code: code,
    language: lang,
    input: stdin || '',
    api_key: 'guest',
  });

  const created = await fetchJSON('https://api.paiza.io/runners/create', {
    method: 'POST',
    body: form,
  }, 20000);

  if (!created || !created.id) throw new Error('paiza 创建任务失败');

  for (let i = 0; i < 80; i++) {
    await sleep(300);
    const d = await fetchJSON(
      `https://api.paiza.io/runners/get_details?id=${created.id}&api_key=guest`,
      {},
      15000
    );
    if (d && d.status === 'completed') {
      // 字段：build_result success|failure，result success|failure|timeout
      let status = 'ok';
      if (d.build_result === 'failure' || d.build_result === 'error') status = 'compile_error';
      else if (d.result === 'timeout') status = 'timeout';
      else if (d.result === 'failure') status = 'runtime_error';

      return {
        status,
        statusText: d.result || status,
        stdout: d.stdout || '',
        stderr: d.stderr || '',
        compileOutput: d.build_stderr || '',
        exitCode: d.exit_code == null ? null : Number(d.exit_code),
        timeMs: d.time ? Math.round(parseFloat(d.time) * 1000) : null,
        memoryKb: d.memory ? Math.round(parseFloat(d.memory) / 1024) : null,
      };
    }
  }
  throw new Error('paiza 超时未返回结果');
}

/* ---------------- 后端 2：wandbox ---------------- */

async function runWandbox({ code, langKey, stdin }) {
  const compiler = LANGS[langKey] && LANGS[langKey].wandbox;
  if (!compiler) throw new Error(`wandbox 不支持语言 ${langKey}`);

  const d = await fetchJSON('https://wandbox.org/api/compile.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ compiler, code, stdin: stdin || '' }),
  });

  let status = 'ok';
  if (d.compiler_error) status = 'compile_error';
  else if (d.signal) status = 'runtime_error';
  else if (Number(d.status) !== 0) status = 'runtime_error';

  return {
    status,
    statusText: status,
    stdout: d.program_output || '',
    stderr: d.program_error || '',
    compileOutput: d.compiler_error || '',
    exitCode: Number(d.status) || 0,
    timeMs: null,
    memoryKb: null,
  };
}

/* ---------------- 后端 3：judge0 ---------------- */

const J0_STATUS = {
  3: 'ok', 4: 'ok',
  5: 'timeout',
  6: 'compile_error',
  7: 'runtime_error', 8: 'runtime_error', 9: 'runtime_error',
  10: 'runtime_error', 11: 'runtime_error', 12: 'runtime_error', 14: 'runtime_error',
  13: 'internal_error',
};

function normalizeJudge0(raw) {
  const id = raw.status && raw.status.id != null ? raw.status.id : 13;
  return {
    statusId: id,
    status: J0_STATUS[id] || 'internal_error',
    statusText: (raw.status && raw.status.description) || 'Unknown',
    stdout: b64decode(raw.stdout),
    stderr: b64decode(raw.stderr),
    compileOutput: b64decode(raw.compile_output),
    exitCode: raw.exit_code == null ? null : raw.exit_code,
    timeMs: raw.time ? Math.round(parseFloat(raw.time) * 1000) : null,
    memoryKb: raw.memory == null ? null : Math.round(raw.memory),
  };
}

async function runJudge0({ code, langKey, stdin, timeLimit, memoryKb }) {
  const { endpoint } = await getSettings();
  const langId = LANGS[langKey] && LANGS[langKey].judge0;
  if (!langId) throw new Error(`judge0 不支持语言 ${langKey}`);

  const body = {
    source_code: b64encode(code),
    language_id: langId,
    stdin: b64encode(stdin || ''),
    cpu_time_limit: Math.max(1, Math.min(10, timeLimit || 2)),
    cpu_extra_time: 0.5,
    wall_time_limit: 30,
    memory_limit: Math.max(32768, Math.min(524288, memoryKb || 65536)),
    redirect_stderr_to_stdout: false,
  };

  const created = await fetchJSON(
    `${endpoint}/submissions?base64_encoded=true&wait=true`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    25000
  );

  if (created && created.status) return normalizeJudge0(created);

  if (created && created.token) {
    for (let i = 0; i < 60; i++) {
      await sleep(400);
      const d = await fetchJSON(`${endpoint}/submissions/${created.token}?base64_encoded=true&fields=*`);
      if (d && d.status && d.status.id >= 3) return normalizeJudge0(d);
    }
    throw new Error('judge0 超时未返回结果');
  }
  throw new Error('judge0 返回了无法识别的响应');
}

/* ---------------- 调度 ---------------- */

const RUNNERS = { paiza: runPaiza, wandbox: runWandbox, judge0: runJudge0 };
const AUTO_ORDER = ['paiza', 'wandbox', 'judge0'];

async function runSubmission(payload) {
  const { provider } = await getSettings();
  const order = provider === 'auto' ? AUTO_ORDER : [provider];

  const failures = [];
  let firstCompileError = null;

  for (const name of order) {
    let result;
    try {
      result = await RUNNERS[name](payload);
    } catch (err) {
      failures.push(`${name}: ${err.message}`);
      continue;
    }

    // 各后端用的编译器不同（clang / gcc），对个别写法判断会有出入。
    // 编译失败时换一个编译器复核，避免把能编过的代码误判成 CE。
    if (result.status === 'compile_error' && order.length > 1) {
      if (!firstCompileError) firstCompileError = { ...result, provider: name };
      continue;
    }

    return { ...result, provider: name };
  }

  if (firstCompileError) return firstCompileError;

  return {
    error: '所有编译后端都失败了',
    hint: '可能是网络问题。到扩展设置里换一个后端，或自己部署 judge0。',
    detail: failures.join('\n'),
  };
}

/* ---------------- 消息路由 ---------------- */

async function pingProvider(name) {
  const t0 = Date.now();
  try {
    if (name === 'paiza') {
      await fetchJSON('https://api.paiza.io/runners/get_status?id=guest&api_key=guest', {}, 12000);
    } else if (name === 'wandbox') {
      await fetchJSON('https://wandbox.org/api/list.json', {}, 15000);
    } else {
      const { endpoint } = await getSettings();
      await fetchJSON(`${endpoint}/about`, {}, 12000);
    }
    return { name, ok: true, ms: Date.now() - t0 };
  } catch (err) {
    return { name, ok: false, ms: Date.now() - t0, error: err.message };
  }
}

/* 点工具栏图标 → 打开设置页 */
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handle = async () => {
    try {
      switch (msg && msg.type) {
        case 'RUN':
          return await runSubmission(msg.payload || {});

        case 'PING': {
          const results = await Promise.all(['paiza', 'wandbox', 'judge0'].map(pingProvider));
          return { ok: true, results };
        }

        case 'OPEN_OPTIONS':
          chrome.runtime.openOptionsPage();
          return { ok: true };


        default:
          return { error: `未知消息类型：${msg && msg.type}` };
      }
    } catch (err) {
      return { error: String((err && err.message) || err) };
    }
  };

  handle().then(sendResponse);
  return true;
});
