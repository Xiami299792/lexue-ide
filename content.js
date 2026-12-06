/**
 * 内容脚本：把乐学 mod_programming 题目页切成 IDE 双栏
 * ------------------------------------------------------------------
 * 左边是原题面（克隆，不动真实 DOM），右边是完整编辑器。
 * 页面已经公开了全部测试用例（输入 + 期望输出 + 时限 + 内存），
 * 所以这里做的是：解析用例 → 本地编译运行 → 自动比对 → 报告通过情况。
 * 不点页面上的任何按钮、不改动乐学的 DOM、不碰 sesskey。
 */
(() => {
  'use strict';

  if (window.__LEXUE_SELFTEST_LOADED__) return;
  window.__LEXUE_SELFTEST_LOADED__ = true;

  /* ================= 常量 ================= */

  const LANGS = [
    { key: 'c', label: 'C (GCC)' },
    { key: 'cpp', label: 'C++ (GCC)' },
    { key: 'py3', label: 'Python 3' },
    { key: 'java', label: 'Java' },
  ];

  const INDENT = '    ';

  const cmid = (document.body.className.match(/cmid-(\d+)/) || [])[1] || 'unknown';
  const storeKey = `lexue-selftest:${cmid}`;

  const state = {
    cases: [],
    lang: 'c',
    code: '',
    brute: '',
    gen: '',
    running: false,
    submitting: false,
    genBusy: false,
    genCases: [],
    mounted: false,
    root: null,
    results: new Map(), // idx -> { state, ... }
    lastProvider: '',
  };

  let ui = null;

  /* ================= 解析页面上的测试用例 ================= */

  const NEWLINE_MARK = /\u21b5/g; // ↵ 是页面用来表示换行的符号

  function listToText(td) {
    if (!td) return null;
    const ol = td.querySelector('ol');
    if (ol) {
      const lines = Array.from(ol.querySelectorAll(':scope > li')).map((li) =>
        li.textContent.replace(NEWLINE_MARK, '').replace(/\u00a0/g, ' ')
      );
      return lines.join('\n');
    }
    const txt = (td.textContent || '').replace(NEWLINE_MARK, '');
    return txt.trim() === '' ? null : txt;
  }

  function parseTimeLimit(text) {
    if (!text) return 1;
    const m = String(text).match(/([\d.]+)\s*(秒|s|ms)/i);
    if (!m) return 1;
    const v = parseFloat(m[1]);
    return /ms/i.test(m[2]) ? Math.max(1, v / 1000) : v;
  }

  function parseMemoryKb(text) {
    if (!text) return 65536;
    const s = String(text).trim();
    const m = s.match(/([\d.]+)\s*(M|MB|K|KB|G|GB)?/i);
    if (!m) return 65536;
    const v = parseFloat(m[1]);
    const unit = (m[2] || 'M').toUpperCase();
    if (unit.startsWith('G')) return v * 1024 * 1024;
    if (unit.startsWith('K')) return v;
    return v * 1024;
  }

  function parseCasesFromTable(table) {
    if (!table) return [];

    const rows = Array.from(table.querySelectorAll('tbody > tr'));
    const out = [];

    for (const tr of rows) {
      const cells = Array.from(tr.children);
      if (cells.length < 5) continue;

      const inTd = tr.querySelector('td.programming-io.c1') || cells[1];
      const outTd = tr.querySelector('td.programming-io.c2') || cells[2];

      const input = listToText(inTd);
      if (input === null) continue;

      out.push({
        idx: out.length,
        label: (cells[0].textContent || `用例 ${out.length + 1}`).trim(),
        input,
        expected: listToText(outTd) || '',
        timeLimit: parseTimeLimit(cells[3].textContent),
        memoryKb: parseMemoryKb(cells[4].textContent),
      });
    }
    return out;
  }

  function parseCases() {
    return parseCasesFromTable(document.querySelector('.testcase-table table'));
  }

  /* ================= 从题面推断数据形状 ================= */

  const CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

  function toNumber(s) {
    if (!s) return NaN;
    const t = String(s).replace(/\s+/g, '');
    const pow = t.match(/^(\d+)\^(\d+)$/);
    if (pow) return Math.pow(Number(pow[1]), Number(pow[2]));
    const n = Number(t);
    return Number.isFinite(n) ? n : NaN;
  }

  // 只做「常见形状」的启发式：几行几列、每个变量的上下界
  function parseInputSpec(text) {
    const spec = { vars: [], ranges: {}, shape: 'scalars', countVar: null, perRow: 1 };
    if (!text) return spec;
    const src = String(text).replace(/\r/g, '');

    const head = src.match(
      /([一二两三四五六七八九十\d]+)\s*个\s*(?:正|非负)?整数\s*([a-zA-Z](?:\s*[,，、]?\s*[a-zA-Z])*)/
    );
    if (head) {
      const raw = head[1];
      const count = CN_NUM[raw] || Number(raw) || 0;
      const names = head[2].replace(/[^a-zA-Z]/g, '').split('');
      spec.vars = (count ? names.slice(0, count) : names).filter(Boolean);
    }

    let m;
    const both = /(\d+(?:\s*\^\s*\d+)?)\s*[≤<]=?\s*([a-zA-Z])\s*[≤<]=?\s*(\d+(?:\s*\^\s*\d+)?)/g;
    while ((m = both.exec(src))) {
      spec.ranges[m[2]] = [toNumber(m[1]), toNumber(m[3])];
    }

    const upper = /([a-zA-Z])\s*[≤<]=?\s*(\d+(?:\s*\^\s*\d+)?)/g;
    while ((m = upper.exec(src))) {
      if (!spec.ranges[m[1]]) spec.ranges[m[1]] = [0, toNumber(m[2])];
    }

    const arr = src.match(/([a-zA-Z])\s*个\s*(?:正|非负)?整数/);
    if (arr && spec.vars.includes(arr[1])) {
      spec.shape = 'array';
      spec.countVar = arr[1];
    }

    const rows = src.match(/(?:接下来|以下|随后|后面)\s*([a-zA-Z])\s*行/);
    if (rows && spec.vars.includes(rows[1])) {
      spec.shape = 'rows';
      spec.countVar = rows[1];
    }

    const perRow = src.match(/每行\s*([一二两三四五六七八九十\d]+)\s*个/);
    if (perRow) spec.perRow = CN_NUM[perRow[1]] || Number(perRow[1]) || 1;

    return spec;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 随机数据优先小值：大部分落在 0..30，少量贴边界，避免暴力/朴素解自己先超时
  function sampleInput(spec, seed) {
    const rnd = mulberry32(Math.floor(seed) || 1);

    const lo = (v) => {
      const r = spec.ranges[v];
      return r && Number.isFinite(r[0]) ? Math.max(0, r[0]) : 0;
    };
    const hi = (v) => {
      const r = spec.ranges[v];
      return r && Number.isFinite(r[1]) ? r[1] : 20;
    };

    const pick = (v) => {
      const a = lo(v);
      const b = hi(v);
      if (b <= a) return a;
      const small = Math.min(b, a + 30);
      const r = rnd();
      if (r < 0.22) return a + Math.floor(rnd() * Math.min(3, b - a + 1));
      if (r < 0.28) return small;
      return a + Math.floor(rnd() * (small - a + 1));
    };

    const count = (v) => Math.max(0, Math.min(8, pick(v)));

    const vars = spec.vars.length ? spec.vars : ['n'];
    const values = {};
    for (const v of vars) values[v] = spec.countVar === v ? count(v) : pick(v);

    const lines = [vars.map((v) => values[v]).join(' ')];

    if (spec.shape === 'array') {
      const n = values[spec.countVar];
      lines.push(Array.from({ length: n }, () => pick('__item')).join(' '));
    } else if (spec.shape === 'rows') {
      const n = values[spec.countVar];
      const per = Math.max(1, Math.min(4, spec.perRow || 2));
      for (let i = 0; i < n; i++) {
        lines.push(Array.from({ length: per }, () => pick('__item')).join(' '));
      }
    }

    return lines.join('\n') + '\n';
  }

  function specSummary(spec) {
    if (!spec.vars.length) return '';
    const vars = spec.vars
      .map((v) => {
        const r = spec.ranges[v];
        return r ? `${v}∈[${r[0]},${r[1]}]` : `${v}`;
      })
      .join('，');
    const shape =
      spec.shape === 'array' ? ` · 后面 ${spec.countVar} 个整数`
      : spec.shape === 'rows' ? ` · 后面 ${spec.countVar} 行`
      : '';
    return `一行 ${spec.vars.length} 个整数：${vars}${shape}`;
  }

  /* ================= 比对 ================= */

  function normalizeText(s) {
    return String(s == null ? '' : s)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/, ''))
      .join('\n')
      .replace(/\n+$/, '');
  }

  function firstDiffLine(expected, actual) {
    const a = normalizeText(expected).split('\n');
    const b = normalizeText(actual).split('\n');
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if ((a[i] ?? '') !== (b[i] ?? '')) return i + 1;
    }
    return 0;
  }

  /* ================= 与后台通信 ================= */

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

  /* ================= 用例来源 ================= */

  // 提交页 / 结果页 / 历史页没有测试点表格，回题目页取一次并缓存下来
  function caseId() {
    const fromUrl = new URLSearchParams(location.search).get('id');
    return fromUrl || cmid;
  }

  function readCaseCache() {
    const key = `lx-cases:${caseId()}`;
    return new Promise((resolve) => {
      chrome.storage.local.get(key, (d) => {
        const hit = d && d[key];
        if (!hit || !Array.isArray(hit.cases) || !hit.cases.length) return resolve(null);
        if (Date.now() - (hit.savedAt || 0) > 3600e3) return resolve(null); // 1 小时过期
        resolve(hit.cases);
      });
    });
  }

  function writeCaseCache(cases) {
    const data = {};
    data[`lx-cases:${caseId()}`] = { cases, savedAt: Date.now() };
    chrome.storage.local.set(data);
  }

  async function loadCases() {
    const own = parseCases();
    if (own.length) {
      writeCaseCache(own);
      return own;
    }

    const cached = await readCaseCache();
    if (cached) return cached;

    const id = caseId();
    if (!/^\d+$/.test(String(id))) return [];

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`/mod/programming/view.php?id=${id}`, {
        credentials: 'same-origin',
        signal: ctrl.signal,
      });
      if (!res.ok) return [];
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const cases = parseCasesFromTable(doc.querySelector('.testcase-table table'));
      if (cases.length) writeCaseCache(cases);
      return cases;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /* ================= 代码高亮 ================= */

  function escapeHTML(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* ---- 着色分类：参考 VS Code Light+ ---- */

  // 控制流：VS 里是紫色 #AF00DB
  const KW_CTRL = 'if|else|for|while|do|switch|case|default|break|continue|return|goto|sizeof';

  // 其余关键字（含内建类型）：VS 里是蓝色 #0000FF
  const KW_OTHER =
    'auto|char|const|double|enum|extern|float|inline|int|long|register|restrict|short|signed|static|struct|typedef|union|unsigned|void|volatile|bool|true|false|NULL|class|namespace|using|template|typename|public|private|protected|virtual|new|delete|nullptr|constexpr';

  // 顺序要紧：控制流 → 关键字 → 全大写宏 → 函数调用
  const PLAIN_RE = new RegExp(
    `\\b(${KW_CTRL})\\b|\\b(${KW_OTHER})\\b|\\b([A-Z][A-Z0-9_]{2,})\\b|\\b([A-Za-z_]\\w*)(?=\\s*\\()`,
    'g'
  );

  // 注释 / 字符串 / 字符常量 / 预处理指令 / 数字
  const TOKEN_RE =
    /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:\\.|[^"\\\n])*")|('(?:\\.|[^'\\\n])*')|(^[ \t]*#[ \t]*[A-Za-z]+[^\n]*)|(\b\d+(?:\.\d+)?[fFlLuU]*\b)/gm;

  function paintPlain(seg) {
    return escapeHTML(seg).replace(PLAIN_RE, (m, ctrl, kw, macro, fn) => {
      if (ctrl) return `<span class="kw-ctrl">${m}</span>`;
      if (kw) return `<span class="kw">${m}</span>`;
      if (macro) return `<span class="macro">${m}</span>`;
      return `<span class="fn">${fn}</span>`;
    });
  }

  // 字符串/字符常量：转义序列单独上色（VS 里是红色 #EE0000）
  function paintQuoted(raw) {
    let out = '';
    let last = 0;
    const re = /\\./g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      out += escapeHTML(raw.slice(last, m.index));
      out += `<span class="esc">${escapeHTML(m[0])}</span>`;
      last = m.index + m[0].length;
    }
    out += escapeHTML(raw.slice(last));
    return `<span class="str">${out}</span>`;
  }

  // 预处理指令：指令名灰、尖括号/引号里的头文件名红
  function paintPP(raw) {
    const m = raw.match(/^([ \t]*#[ \t]*[A-Za-z]+)([\s\S]*)$/);
    if (!m) return `<span class="pp">${escapeHTML(raw)}</span>`;
    const rest = escapeHTML(m[2]).replace(/(&lt;[^&\n]*?&gt;|"[^"\n]*")/g, '<span class="hdr">$1</span>');
    return `<span class="pp">${escapeHTML(m[1])}${rest}</span>`;
  }

  function highlight(src) {
    let out = '';
    let last = 0;
    let m;
    TOKEN_RE.lastIndex = 0;

    while ((m = TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) out += paintPlain(src.slice(last, m.index));

      if (m[1]) out += `<span class="cm">${escapeHTML(m[1])}</span>`;
      else if (m[2] || m[3]) out += paintQuoted(m[0]);
      else if (m[4]) out += paintPP(m[4]);
      else out += `<span class="num">${escapeHTML(m[0])}</span>`;

      last = m.index + m[0].length;
      if (m[0].length === 0) TOKEN_RE.lastIndex += 1;
    }
    out += paintPlain(src.slice(last));
    return out + '\n'; // 末尾补一行，避免最后一行被裁掉
  }

  function refreshEditor() {
    if (!ui) return;
    const src = ui.code.value;

    const count = src.split('\n').length;
    let nums = '';
    for (let i = 1; i <= count; i++) nums += i + '\n';
    ui.gutter.textContent = nums;

    try {
      ui.hlCode.innerHTML = highlight(src);
    } catch {
      ui.hlCode.textContent = src;
    }
    syncScroll();
    updateCaretLine();
  }

  // 当前行高亮：跟随光标，纯视觉，不影响内容
  function updateCaretLine() {
    if (!ui || !ui.lineHl) return;
    const pos = ui.code.selectionStart || 0;
    const line = ui.code.value.slice(0, pos).split('\n').length - 1;
    ui.lineHl.style.transform = `translateY(${line * 24}px)`;
  }

  function syncScroll() {
    if (!ui) return;
    ui.gutter.scrollTop = ui.code.scrollTop;
    ui.hl.scrollTop = ui.code.scrollTop;
    ui.hl.scrollLeft = ui.code.scrollLeft;
  }

  /* ================= 编辑行为 ================= */

  // 用 execCommand 插入，保留浏览器原生撤销栈
  function insertText(text) {
    const ta = ui.code;
    ta.focus();

    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (!ok) {
      const s = ta.selectionStart;
      const t = ta.selectionEnd;
      ta.setRangeText(text, s, t, 'end');
      onEdit();
    }
  }

  function lineBounds(value, s, t) {
    const from = value.lastIndexOf('\n', s - 1) + 1;
    const nl = value.indexOf('\n', t);
    const to = nl === -1 ? value.length : nl;
    return { from, to };
  }

  function shiftIndent(outdent) {
    const ta = ui.code;
    const v = ta.value;
    const { from, to } = lineBounds(v, ta.selectionStart, ta.selectionEnd);
    const block = v.slice(from, to);

    const next = block
      .split('\n')
      .map((l) => (outdent ? l.replace(/^ {1,4}|^\t/, '') : INDENT + l))
      .join('\n');

    if (next === block) return;

    ta.setSelectionRange(from, to);
    insertText(next);
    ta.setSelectionRange(from, from + next.length);
  }

  function handleEnter(e) {
    const ta = ui.code;
    const s = ta.selectionStart;
    const v = ta.value;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    const before = v.slice(lineStart, s);
    const baseIndent = (before.match(/^[ \t]*/) || [''])[0];
    const opensBlock = /[{([]\s*$/.test(before);
    const nextChar = v[s] || '';

    e.preventDefault();

    if (opensBlock && /[}\])]/.test(nextChar)) {
      // 光标在两个括号之间：展开成三行，并回到中间
      insertText('\n' + baseIndent + INDENT + '\n' + baseIndent);
      const back = ('\n' + baseIndent).length;
      const pos = ta.selectionStart - back;
      ta.setSelectionRange(pos, pos);
      return;
    }

    insertText('\n' + baseIndent + (opensBlock ? INDENT : ''));
  }

  function wireEditorKeys() {
    const ta = ui.code;

    ta.addEventListener('keydown', (e) => {
      // Ctrl / Cmd + Enter 运行
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        runAll({ onlyFail: false });
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey) {
          shiftIndent(true);
        } else if (ta.selectionStart !== ta.selectionEnd) {
          shiftIndent(false);
        } else {
          insertText(INDENT);
        }
        return;
      }

      if (e.key === 'Enter' && !e.isComposing) {
        handleEnter(e);
        return;
      }
    });

    ta.addEventListener('scroll', syncScroll);

    ta.addEventListener('input', onEdit);

    // 光标移动时更新当前行高亮
    ['keyup', 'click', 'select', 'focus'].forEach((ev) => {
      ta.addEventListener(ev, () => requestAnimationFrame(updateCaretLine));
    });
  }

  function onEdit() {
    if (!ui) return;
    state.code = ui.code.value;
    refreshEditor();
    clearTimeout(onEdit._t);
    onEdit._t = setTimeout(persist, 400);
  }

  /* ================= 分屏布局 ================= */

  const PAGE_CSS = `
html.lx-ide-on, html.lx-ide-on body { overflow: hidden !important; }

/*
 * 版面令牌同样取自洛谷：主色 rgb(52,152,219)，次要文字 rgb(89,89,89)，
 * 分割线 rgb(240,240,240)，卡片圆角 4~6px，顶栏 3.5rem。
 */
#lx-ide {
  position: fixed; inset: 0; z-index: 2147483000;
  display: flex; align-items: stretch; background: #fff; color: #262626;
  font: 14px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI",
        "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}
#lx-ide .lx-left {
  flex: 1 1 56%; min-width: 300px; overflow: auto;
  border-right: 1px solid #f0f0f0; background: #fff;
}
#lx-ide .lx-body { padding: 8px 30px 80px; max-width: 900px; }
#lx-ide .lx-body .nav-tabs { margin-bottom: 16px !important; }
#lx-ide .lx-body .testcase-table { margin-top: 8px; }
#lx-ide .lx-right { flex: 1 1 44%; min-width: 380px; }

/* 提交页等没有题面的页面：IDE 独占整屏 */
#lx-ide[data-solo="1"] .lx-right { flex: 1 1 100%; min-width: 0; }

#lx-ide-pill {
  position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;
  display: inline-flex; align-items: center; gap: 7px;
  padding: 9px 16px; border: 0; border-radius: 4px;
  background: #3498db; color: #fff; cursor: pointer;
  font: 13px/1 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  box-shadow: 0 3px 12px rgba(52,152,219,.35);
}
#lx-ide-pill:hover { background: #2980b9; }
  `;


  function injectPageCSS() {
    if (document.getElementById('lx-ide-style')) return;
    const style = document.createElement('style');
    style.id = 'lx-ide-style';
    style.textContent = PAGE_CSS;
    document.head.appendChild(style);
  }

  function mountIDE() {
    if (state.mounted) return;
    injectPageCSS();
    document.getElementById('lx-ide-pill')?.remove();

    const root = document.createElement('div');
    root.id = 'lx-ide';

    /* ---- 左栏：题面（只有题目页才需要；提交页等直接全屏 IDE） ---- */
    const hasProblemPane = !!document.querySelector('.testcase-table');

    if (hasProblemPane) {
      const left = document.createElement('div');
      left.className = 'lx-left';

      const body = document.createElement('div');
      body.className = 'lx-body';

      const source =
        document.querySelector('[role="main"]') || document.querySelector('#region-main');
      if (source) {
        const clone = source.cloneNode(true);
        clone.querySelectorAll('script').forEach((n) => n.remove());
        clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
        clone
          .querySelectorAll('.activity-navigation, .urlselect, form[id^="url_select"]')
          .forEach((n) => n.remove());
        body.appendChild(clone);
      }

      left.appendChild(body);
      root.appendChild(left);
    }

    /* ---- 右栏：IDE ---- */
    const right = document.createElement('div');
    right.className = 'lx-right';
    root.appendChild(right);

    document.body.appendChild(root);
    document.documentElement.classList.add('lx-ide-on');
    root.dataset.solo = hasProblemPane ? '0' : '1';

    state.root = root;
    state.mounted = true;

    buildIDE(right);
  }

  function unmountIDE() {
    if (!state.mounted) return;
    if (ui) state.code = ui.code.value;
    state.root.remove();
    state.root = null;
    state.mounted = false;
    ui = null;
    document.documentElement.classList.remove('lx-ide-on');
    persist();
    showPill();
  }

  function showPill() {
    if (document.getElementById('lx-ide-pill')) return;
    const pill = document.createElement('button');
    pill.id = 'lx-ide-pill';
    pill.type = 'button';
    pill.textContent = '打开 IDE';
    pill.title = '在本地编译并自测这道题';
    pill.addEventListener('click', async () => {
      pill.textContent = '加载中…';
      pill.disabled = true;
      if (!state.cases.length) {
        try {
          state.cases = await loadCases();
        } catch {
          state.cases = [];
        }
      }
      pill.remove();
      mountIDE();
    });
    document.body.appendChild(pill);
  }

  /* ================= IDE 界面 ================= */

  const ICON = {
    gear: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    play: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    upload: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
    check: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    cross: '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
    dot: '<svg width="6" height="6" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="currentColor"/></svg>',
  };

  const IDE_CSS = `
:host { all: initial; display: block; height: 100%; }
*, *::before, *::after { box-sizing: border-box; }

/*
 * 设计令牌全部取自洛谷前端 CSS（fecdn.luogu.com.cn/columba/loader.*.css）：
 *   --lcolor--primary        52, 152, 219   → #3498db
 *   --lcolor--text-2         89, 89, 89     → #595959
 *   --lcolor--text-3         140, 140, 140  → #8c8c8c
 *   --lcolor--border-2       240, 240, 240  → #f0f0f0
 *   --lcolor--fill-2         240, 240, 240  → #f0f0f0
 * 代码配色取自洛谷代码块主题（Atom One Light）：
 *   background #fafafa / 正文 #383a42 / 注释 #a0a1a7 / 关键字 #a626a4
 *   字符串 #50a14f / 数字 #b76b01 / 函数 #4078f2
 * 代码字体同洛谷：Fira Code, Fira Mono, Menlo, Consolas, DejaVu Sans Mono
 */
.ide {
  --text: #262626;
  --text-2: #595959;
  --text-3: #8c8c8c;
  --line: #f0f0f0;
  --line-strong: #e5e5e5;
  --soft: #fafafa;
  --code-bg: #fafafa;
  --blue: #3498db;
  --blue-dark: #2980b9;
  --ok: #50a14f;
  --danger: #e45649;
  --warn: #b76b01;

  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
             "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-code: "Cascadia Mono", "Fira Code", "Fira Mono", Menlo, Consolas,
               "DejaVu Sans Mono", monospace;

  width: 100%; height: 100%; display: flex; flex-direction: column;
  background: #fff; color: var(--text);
  font: 13px/1.6 var(--font-ui);
  -webkit-font-smoothing: antialiased;
}
.grow { flex: 1; }

/* ---------- 顶栏 ---------- */
.bar {
  flex: none; height: 44px; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; border-bottom: 1px solid var(--line); background: #fff;
}
.grow { flex: 1; }

.icon {
  width: 28px; height: 28px; padding: 0; border: 0; border-radius: 4px;
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: var(--text-2); cursor: pointer;
}
.icon:hover { background: var(--soft); color: var(--text); }

select.lang {
  appearance: none; -webkit-appearance: none;
  height: 28px; padding: 0 24px 0 9px;
  border: 1px solid var(--line-strong); border-radius: 4px;
  background-color: #fff; color: var(--text);
  font-size: 12.5px; font-family: var(--font-ui); cursor: pointer; outline: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 24 24' fill='none' stroke='%238c8c8c' stroke-width='2.6'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 7px center;
}
select.lang:focus { border-color: var(--blue); box-shadow: 0 0 0 2px rgba(52,152,219,.15); }

/* 运行 = 本地自测（次要，深色）；提交 = 正式评测（主要，蓝色） */
.btn {
  height: 28px; padding: 0 13px; display: inline-flex; align-items: center; gap: 6px;
  border: 0; border-radius: 4px; font-size: 13px; font-weight: 500;
  font-family: var(--font-ui); cursor: pointer;
}
.btn svg { margin-top: 1px; }
.btn:disabled { opacity: .55; cursor: not-allowed; }

.run { background: #262626; color: #fff; }
.run:hover:not(:disabled) { background: #000; }

.submit { background: var(--blue); color: #fff; }
.submit:hover:not(:disabled) { background: var(--blue-dark); }
.submit[data-busy="1"] { opacity: .6; }

.btn.ghost {
  background: #fff; color: var(--text-2); border: 1px solid var(--line-strong);
}
.btn.ghost:hover:not(:disabled) { border-color: var(--blue); color: var(--blue); }

/* ---------- 编辑器 ---------- */
.editor { flex: 3 1 0; min-height: 160px; display: flex; overflow: hidden; }

.gutter {
  flex: none; width: 46px; padding: 12px 8px 12px 0;
  text-align: right; white-space: pre; overflow: hidden;
  color: #b8b8b8; background: #f5f5f5;
  border-right: 1px solid var(--line);
  font-family: var(--font-code);
  font-size: 13px;
  line-height: 24px;
  user-select: none;
}

.codewrap { position: relative; flex: 1 1 auto; min-width: 0; background: var(--code-bg); }

/* 当前行高亮 */
.line-hl {
  position: absolute; left: 0; right: 0; top: 12px; height: 24px;
  background: #ececec; pointer-events: none; z-index: 0;
}

.hl, .code {
  position: absolute; inset: 0; margin: 0; border: 0; padding: 12px 16px;
  font-family: var(--font-code);
  font-size: 13px;
  line-height: 24px;
  font-variant-ligatures: none;
  tab-size: 4; -moz-tab-size: 4; white-space: pre; overflow: auto;
}
.hl { overflow: hidden; pointer-events: none; color: #383a42; z-index: 1; }
.hl code { font: inherit; white-space: inherit; }
.code {
  background: transparent; color: transparent; -webkit-text-fill-color: transparent;
  caret-color: #383a42; resize: none; outline: none; display: block;
  z-index: 2;
}
.code::selection { background: rgba(52,152,219,.20); }
.code::placeholder { color: #bfbfbf; -webkit-text-fill-color: #bfbfbf; }

/* Atom One Light */
/* 语法着色：VS Code Light+ */
.kw-ctrl { color: #af00db; }              /* if / for / return … */
.kw { color: #0000ff; }                   /* int / const / struct … */
.macro { color: #0070c1; }                /* MAXN 这类全大写宏 */
.fn { color: #795e26; }                   /* 函数调用 */
.str { color: #a31515; }                  /* 字符串、字符常量 */
.str .esc { color: #ee0000; }             /* \n 这类转义 */
.num { color: #098658; }
.cm { color: #008000; font-style: italic; }
.pp { color: #808080; }                   /* #include 等指令 */
.pp .hdr { color: #a31515; }              /* <stdio.h> */

/* ---------- 结果区 ---------- */
.io {
  flex: 2 1 0; display: flex; flex-direction: column;
  border-top: 1px solid var(--line); min-height: 150px;
  background: #fff;
}
.io-head {
  flex: none; height: 36px; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; border-bottom: 1px solid var(--line);
  background: var(--soft);
}
.io-title { font-size: 12.5px; font-weight: 600; }
.status { font-size: 11.5px; color: var(--text-3); }
.summary { font-size: 12px; color: var(--text-2); }
.summary.pass { color: var(--ok); font-weight: 500; }
.summary.fail { color: var(--danger); }

.link {
  border: 0; background: transparent; color: var(--blue);
  font-family: var(--font-ui); font-size: 12px; line-height: 1;
  cursor: pointer; padding: 4px 6px; border-radius: 4px;
}
.link:hover { background: rgba(52,152,219,.08); }

.cases { flex: 1 1 auto; overflow: auto; }

.case { padding: 10px 14px 10px 12px; border-bottom: 1px solid #f7f7f7; }
.case:hover { background: #fcfcfc; }
.case-line { display: flex; align-items: center; gap: 9px; }

.badge {
  flex: none; width: 16px; height: 16px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: #ebebeb; color: #fff;
}
.case[data-state="pass"] .badge { background: var(--ok); }
.case[data-state="fail"] .badge { background: var(--danger); }
.case[data-state="error"] .badge { background: var(--warn); }
.case[data-state="running"] .badge { background: #ebebeb; color: var(--blue); animation: lx-pulse 1s ease-in-out infinite; }
@keyframes lx-pulse { 50% { opacity: .35; } }

.label { font-size: 12.5px; }
.meta { margin-left: auto; font-size: 11.5px; color: var(--text-3); }
.case[data-state="fail"] .meta, .case[data-state="error"] .meta { color: var(--danger); }

/* 单跑一个用例 */
.run-one {
  flex: none; width: 22px; height: 22px; padding: 0; margin-left: 2px;
  display: inline-flex; align-items: center; justify-content: center;
  border: 0; border-radius: 4px; background: transparent;
  color: #c9c9c9; cursor: pointer;
}
.run-one:hover { background: rgba(52,152,219,.1); color: var(--blue); }
.run-one svg { width: 10px; height: 10px; }
.ide[data-busy="1"] .run-one { opacity: .35; pointer-events: none; }

.detail { margin: 8px 0 2px 24px; display: flex; flex-direction: column; gap: 8px; }
.kv .k {
  display: block; font-size: 10.5px; color: var(--text-3);
  margin-bottom: 3px; letter-spacing: .3px;
}
.kv pre {
  margin: 0; padding: 8px 10px; max-height: 140px; overflow: auto;
  background: var(--soft); border: 1px solid var(--line); border-radius: 4px;
  font-family: var(--font-code);
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap; word-break: break-all; color: #383a42;
}
.kv.bad pre { background: #fdf3f2; border-color: #f7d9d5; color: #a1352a; }
.kv.ok pre { background: #f4faf5; border-color: #d9ecd9; color: #2f6b3a; }

.hint { font-size: 11.5px; color: var(--warn); line-height: 1.6; white-space: pre-wrap; }

/* ---------- AI 抽屉 ---------- */
.ide { position: relative; }
.drawer {
  position: absolute; inset: 0; z-index: 20;
  display: flex; flex-direction: column; background: #fff;
}
.drawer[hidden] { display: none; }
.drawer-head {
  flex: none; height: 40px; display: flex; align-items: center; gap: 8px;
  padding: 0 14px; border-bottom: 1px solid var(--line);
  font-size: 12.5px; font-weight: 600;
}

.empty-tip { color: var(--text-3); font-size: 12px; text-align: center; padding: 24px 10px; }

.pane { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 0; }

/* 随机测试 */
.gen-bar {
  flex: none; display: flex; gap: 8px; padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.gen-count {
.gen-spec {
  flex: none; padding: 8px 14px; background: var(--soft);
  border-bottom: 1px solid var(--line);
  font-size: 11.5px; color: var(--text-2); word-break: break-all;
}
.gen-spec[data-ok="0"] { color: var(--warn); }
.gen-count {
  height: 28px; padding: 0 6px; outline: none;
  border: 1px solid var(--line-strong); border-radius: 4px;
  font-family: var(--font-ui); font-size: 12.5px;
}
.gen-list {
  flex: 1 1 auto; overflow: auto; padding: 10px 14px;
  display: flex; flex-direction: column; gap: 8px;
}
.gen-foot {
  flex: none; display: flex; align-items: center; gap: 8px;
  padding: 10px 14px; border-top: 1px solid var(--line);
}
.gen-status { margin-left: auto; font-size: 11.5px; color: var(--text-3); }

.gcase { border: 1px solid var(--line); border-radius: 4px; padding: 8px 10px; }
.gcase .head { display: flex; align-items: center; gap: 7px; }
.gcase .idx { font-size: 11px; color: var(--text-3); }
.gcase .note { font-size: 12px; color: var(--text-2); }
.gcase .state { margin-left: auto; font-size: 11.5px; color: var(--text-3); }
.gcase[data-state="pass"] { border-color: #cfe9d5; background: #f6fbf7; }
.gcase[data-state="fail"] { border-color: #f7d9d5; background: #fdf6f5; }
.gcase[data-state="error"] { border-color: #f3e0c8; background: #fdf8f1; }
.gcase pre {
  margin: 6px 0 0; padding: 6px 8px; max-height: 120px; overflow: auto;
  background: var(--soft); border-radius: 4px;
  font-family: var(--font-code); font-size: 11.5px; line-height: 1.6;
  white-space: pre-wrap; word-break: break-all; color: #383a42;
}
  `;


  function buildIDE(host) {
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = IDE_CSS;
    shadow.appendChild(style);

    const ide = document.createElement('div');
    ide.className = 'ide';
    ide.innerHTML =
      '<div class="bar">' +
      '  <select class="lang" title="编程语言"></select>' +
      '  <span class="grow"></span>' +
      '  <button class="link" type="button" data-act="exit">退出 IDE 模式</button>' +
      `  <button class="icon" type="button" data-act="settings" title="设置">${ICON.gear}</button>` +
      `  <button class="btn run" type="button" data-act="run-all" title="本地跑全部用例（Ctrl+Enter）">${ICON.play}<span>运行</span></button>` +
      `  <button class="btn ghost" type="button" data-act="test-open" title="随机测试">测试</button>` +
      `  <button class="btn submit" type="button" data-act="submit" title="提交到乐学评测">${ICON.upload}<span>提交</span></button>` +
      '</div>' +
      '<div class="editor">' +
      '  <div class="gutter"></div>' +
      '  <div class="codewrap">' +
      '    <div class="line-hl"></div>' +
      '    <pre class="hl" aria-hidden="true"><code></code></pre>' +
      '    <textarea class="code" spellcheck="false" wrap="off" placeholder="在这里粘贴代码，Ctrl + Enter 运行"></textarea>' +
      '  </div>' +
      '</div>' +
      '<div class="io">' +
      '  <div class="io-head">' +
      '    <span class="io-title">运行结果</span>' +
      '    <span class="status">就绪</span>' +
      '    <span class="grow"></span>' +
      '    <span class="summary"></span>' +
      '    <button class="link" type="button" data-act="run-fail">只跑没过的</button>' +
      '    <button class="link" type="button" data-act="clear">清空</button>' +
      '  </div>' +
      '  <div class="cases"></div>' +
      '</div>' +
      // ---- 随机测试抽屉 ----
      '<div class="drawer" hidden>' +
      '  <div class="drawer-head">' +
      '    <span>随机测试</span>' +
      '    <span class="grow"></span>' +
      '    <button class="icon" type="button" data-act="test-close" title="关闭">✕</button>' +
      '  </div>' +
      '  <div class="pane">' +
      '    <div class="gen-bar">' +
      '      <select class="gen-count"><option>4</option><option selected>8</option><option>12</option><option>16</option></select>' +
      '      <button class="btn submit" type="button" data-act="gen-random">随机生成</button>' +
      '    </div>' +
      '    <div class="gen-spec"></div>' +
      '    <div class="gen-list"><div class="empty-tip">点「随机生成」按题面的输入格式出几组数据，再「运行全部」看你的程序跑出来什么。</div></div>' +
      '    <div class="gen-foot">' +
      '      <button class="btn" type="button" data-act="gen-run">运行全部</button>' +
      '      <button class="btn ghost" type="button" data-act="gen-clear">清空</button>' +
      '      <span class="gen-status"></span>' +
      '    </div>' +
      '  </div>' +
      '</div>';

    shadow.appendChild(ide);

    ui = {
      shadow,
      ide,
      lang: ide.querySelector('.lang'),
      code: ide.querySelector('.code'),
      gutter: ide.querySelector('.gutter'),
      lineHl: ide.querySelector('.line-hl'),
      hl: ide.querySelector('.hl'),
      hlCode: ide.querySelector('.hl code'),
      cases: ide.querySelector('.cases'),
      summary: ide.querySelector('.summary'),
      status: ide.querySelector('.status'),
      runBtn: ide.querySelector('[data-act="run-all"]'),
      drawer: ide.querySelector('.drawer'),
      genCount: ide.querySelector('.gen-count'),
      genSpec: ide.querySelector('.gen-spec'),
      genList: ide.querySelector('.gen-list'),
      genStatus: ide.querySelector('.gen-status'),
    };

    fillLanguages();
    ui.code.value = state.code || '';
    refreshEditor();
    renderCases();
    updateStatusLine();
    wirePanel();
    wireEditorKeys();
  }

  function problemText() {
    const box =
      document.querySelector('.box.description') ||
      document.querySelector('.description') ||
      document.querySelector('[role="main"]');
    return box ? box.textContent || '' : '';
  }

  function openTest() {
    if (!ui) return;
    ui.drawer.hidden = false;
    refreshSpecLine();
  }

  // 题面识别结果，直接摊在测试栏里，别让用户猜它会怎么生成
  function refreshSpecLine() {
    if (!ui) return;
    const spec = parseInputSpec(problemText());
    const ok = spec.vars.length > 0;
    ui.genSpec.textContent = ok
      ? `识别到：${specSummary(spec)}`
      : '没认出题面的输入格式';
    ui.genSpec.dataset.ok = ok ? '1' : '0';
  }

  // 纯本地随机，不花 API，点一下就有
  function generateRandom() {
    if (!ui) return;

    const spec = parseInputSpec(problemText());
    if (!spec.vars.length) {
      setGenStatus('没认出题面的输入格式');
      refreshSpecLine();
      return;
    }

    const n = parseInt(ui.genCount.value, 10) || 8;
    const base = Date.now() % 100000;

    state.genCases = Array.from({ length: n }, (_, i) => ({
      idx: i,
      input: sampleInput(spec, base + i * 7919),
      expected: '',
      note: '',
      state: 'idle',
    }));

    renderGen();
    setGenStatus(`随机生成 ${n} 组`);
  }

  function fillLanguages() {
    const sel = ui.lang;
    sel.innerHTML = '';
    for (const l of LANGS) {
      const opt = document.createElement('option');
      opt.value = l.key;
      opt.textContent = l.label;
      sel.appendChild(opt);
    }
    sel.value = state.lang;
  }

  function wirePanel() {
    ui.shadow.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;

      if (act === 'run-all') runAll({ onlyFail: false });
      else if (act === 'run-fail') runAll({ onlyFail: true });
      else if (act === 'run-one') runOneCase(Number(btn.dataset.idx));
      else if (act === 'submit') submitCode();
      else if (act === 'test-open') openTest();
      else if (act === 'test-close') { ui.drawer.hidden = true; }
      else if (act === 'gen-random') generateRandom();
      else if (act === 'gen-run') runGenCases();
      else if (act === 'gen-clear') {
        state.genCases = [];
        renderGen();
        setGenStatus('');
      }
      else if (act === 'exit') unmountIDE();
      else if (act === 'clear') {
        state.results.clear();
        renderCases();
        setSummary('');
      } else if (act === 'settings') {
        chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' });
      }
    });

    ui.lang.addEventListener('change', () => {
      state.lang = ui.lang.value;
      persist();
    });
  }

  /* ================= 持久化 ================= */

  function persist() {
    const data = {};
    data[storeKey] = {
      code: ui ? ui.code.value : state.code,
      lang: state.lang,
      savedAt: Date.now(),
    };
    chrome.storage.local.set(data);
  }

  /* ================= 运行 ================= */

  function setStatus(text) {
    if (ui) ui.status.textContent = text;
  }

  function setSummary(text, cls) {
    if (!ui) return;
    ui.summary.textContent = text;
    ui.summary.className = 'summary' + (cls ? ' ' + cls : '');
  }

  function updateStatusLine() {
    if (!state.cases.length) setStatus('没有测试用例');
  }

  async function runCases(list) {
    if (!ui || state.running) return;

    const code = ui.code.value;
    if (!code.trim()) {
      setStatus('代码是空的');
      return;
    }
    if (!state.cases.length) {
      setStatus('本页没有公开测试用例，无法比对');
      return;
    }
    if (!list.length) {
      setStatus('没有需要运行的用例');
      return;
    }

    state.running = true;
    ui.runBtn.disabled = true;
    ui.ide.dataset.busy = '1';
    setSummary('');

    for (const c of list) {
      state.results.set(c.idx, { state: 'running' });
      renderCases();
      setStatus(`正在运行 ${c.label} …`);

      const res = await runOne(c, code);
      state.results.set(c.idx, res);
      renderCases();
    }

    state.running = false;
    ui.runBtn.disabled = false;
    delete ui.ide.dataset.busy;

    const via = state.lastProvider ? ` · ${state.lastProvider}` : '';
    setStatus(`完成 · ${list.length} 个用例${via}`);
    updateSummary();
  }

  function runAll({ onlyFail }) {
    const targets = state.cases.filter((c) => {
      if (!onlyFail) return true;
      const r = state.results.get(c.idx);
      return !r || r.state !== 'pass';
    });
    return runCases(targets);
  }

  function runOneCase(idx) {
    const c = state.cases.find((x) => x.idx === idx);
    if (c) runCases([c]);
  }

  function updateSummary() {
    if (!state.cases.length) return;
    const total = state.cases.length;
    const passed = state.cases.filter((c) => {
      const r = state.results.get(c.idx);
      return r && r.state === 'pass';
    }).length;

    if (passed === total) setSummary(`✓ ${total} 个用例全部通过`, 'pass');
    else setSummary(`${passed}/${total} 通过`, 'fail');
  }

  /* ================= 提交到乐学 ================= */

  const LANG_MATCH = {
    c: [/^c$/i, /gcc/i, /c语言/i],
    cpp: [/c\+\+/i, /cpp/i],
    py3: [/python\s*3/i, /python/i],
    java: [/java/i],
  };

  function pickLangOption(select, langKey) {
    const opts = Array.from(select.options);
    for (const re of LANG_MATCH[langKey] || []) {
      const hit = opts.find((o) => re.test(o.textContent || '') || re.test(o.value || ''));
      if (hit) return hit;
    }
    return null;
  }

  function waitForLoad(frame, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('提交页加载超时')), timeout);
      const onLoad = () => {
        clearTimeout(timer);
        frame.removeEventListener('load', onLoad);
        resolve(frame.contentDocument);
      };
      frame.addEventListener('load', onLoad);
    });
  }

  function hiddenFrame(src) {
    const f = document.createElement('iframe');
    f.style.cssText =
      'position:fixed;left:-9999px;top:0;width:1200px;height:900px;border:0;opacity:0;pointer-events:none';
    f.src = src;
    document.body.appendChild(f);
    return f;
  }

  function parseVerdict(doc) {
    if (!doc || !doc.body) return { ok: null, label: '已提交' };

    const rows = Array.from(doc.querySelectorAll('table tr'));
    let ok = 0;
    let bad = 0;
    for (const tr of rows) {
      const t = (tr.textContent || '').trim();
      if (!t) continue;
      if (/(答案正确|通过|Accepted)/i.test(t)) ok++;
      else if (/(答案错误|不通过|错误|编译错误|运行超时|Wrong|Time Limit)/i.test(t)) bad++;
    }

    if (ok && !bad) return { ok: true, label: `已提交 · ${ok} 个测试点通过` };
    if (bad) return { ok: false, label: `已提交 · ${ok}/${ok + bad} 通过` };

    const text = (doc.body.textContent || '').replace(/\s+/g, ' ');
    if (/答案正确|全部通过|恭喜/.test(text)) return { ok: true, label: '已提交 · 答案正确' };
    return { ok: null, label: '已提交' };
  }

  async function submitCode() {
    if (!ui || state.submitting) return;

    const code = ui.code.value;
    if (!code.trim()) {
      setStatus('代码是空的');
      return;
    }

    const total = state.cases.length;
    const passed = state.cases.filter((c) => {
      const r = state.results.get(c.idx);
      return r && r.state === 'pass';
    }).length;
    const warn = total && passed < total ? `\n\n注意：本地还有 ${total - passed} 个用例没通过。` : '';

    if (!window.confirm(`提交到乐学评测？会消耗一次提交机会。${warn}`)) return;

    state.submitting = true;
    const btn = ui.ide.querySelector('[data-act="submit"]');
    if (btn) btn.dataset.busy = '1';
    setStatus('正在提交…');

    const frame = hiddenFrame(`/mod/programming/submit.php?id=${caseId()}`);
    try {
      let doc = await waitForLoad(frame);

      const form = Array.from(doc.querySelectorAll('form')).find((f) => f.querySelector('textarea'));
      if (!form) throw new Error('提交页没有找到代码表单');

      const ta = form.querySelector('textarea[name]');
      if (!ta) throw new Error('提交页没有找到代码框');
      ta.value = code;
      ta.dispatchEvent(new Event('input', { bubbles: true }));

      const sel = form.querySelector('select[name]');
      if (sel) {
        const opt = pickLangOption(sel, state.lang);
        if (opt) sel.value = opt.value;
      }

      const submitBtn =
        form.querySelector('button[type="submit"], input[type="submit"]') ||
        form.querySelector('button[name]');
      if (!submitBtn) throw new Error('提交页没有找到提交按钮');

      const loaded = waitForLoad(frame, 30000);
      submitBtn.click();
      doc = await loaded;

      const verdict = parseVerdict(doc);
      setSummary(verdict.label, verdict.ok === true ? 'pass' : verdict.ok === false ? 'fail' : '');
      setStatus(verdict.ok === true ? '提交成功' : '已提交');
      setTimeout(() => frame.remove(), 1500);
    } catch (err) {
      setStatus(`提交失败：${err.message}`);
      frame.remove();
    } finally {
      state.submitting = false;
      if (btn) delete btn.dataset.busy;
    }
  }

  async function runOne(c, code) {
    let res;
    try {
      res = await send({
        type: 'RUN',
        payload: {
          code,
          langKey: state.lang,
          stdin: c.input.endsWith('\n') ? c.input : c.input + '\n',
          timeLimit: c.timeLimit,
          memoryKb: c.memoryKb,
        },
      });
    } catch (err) {
      return { state: 'error', message: String(err.message || err) };
    }

    if (!res) return { state: 'error', message: '后台没有响应' };
    if (res.provider) state.lastProvider = res.provider;
    if (res.error) {
      return {
        state: 'error',
        message: res.error,
        hint: [res.hint, res.detail].filter(Boolean).join('\n'),
      };
    }

    if (res.status === 'compile_error') {
      return { state: 'error', kind: '编译错误', compileOutput: res.compileOutput, message: '编译没通过' };
    }
    if (res.status === 'timeout') {
      return { state: 'fail', kind: '超时', message: '超时' };
    }
    if (res.status === 'runtime_error') {
      return {
        state: 'error',
        kind: res.statusText || '运行错误',
        stderr: res.stderr,
        message: `程序异常退出${res.exitCode != null ? '（exit ' + res.exitCode + '）' : ''}`,
      };
    }
    if (res.status !== 'ok') {
      return { state: 'error', kind: '错误', message: res.statusText || '未知错误' };
    }

    const same = normalizeText(res.stdout) === normalizeText(c.expected);
    return {
      state: same ? 'pass' : 'fail',
      kind: same ? '通过' : '答案不同',
      actual: res.stdout,
      timeMs: res.timeMs,
      diffLine: same ? 0 : firstDiffLine(c.expected, res.stdout),
    };
  }

  /* ---------- 第一步：出数据 ---------- */

  function setGenStatus(text) {
    if (ui) ui.genStatus.textContent = text || '';
  }

  function renderGen() {
    if (!ui) return;
    const box = ui.genList;
    box.innerHTML = '';

    if (!state.genCases.length) {
      const e = document.createElement('div');
      e.className = 'empty-tip';
      e.textContent = '点「随机生成」按题面的输入格式出几组数据，再「运行全部」看程序输出。';
      box.appendChild(e);
      return;
    }

    state.genCases.forEach((c, i) => {
      const el = document.createElement('div');
      el.className = 'gcase';
      if (c.state) el.dataset.state = c.state;

      const head = document.createElement('div');
      head.className = 'head';

      const idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = `#${i + 1}`;

      const note = document.createElement('span');
      note.className = 'note';
      note.textContent = c.note || '';

      const st = document.createElement('span');
      st.className = 'state';
      st.textContent =
        c.state === 'pass' ? '通过'
        : c.state === 'fail' ? '答案不同'
        : c.state === 'error' ? '出错'
        : c.state === 'running' ? '运行中'
        : c.state === 'ok' ? '已运行'
        : '';

      head.append(idx, note, st);
      el.appendChild(head);

      const pre = document.createElement('pre');
      pre.textContent =
        `输入：\n${c.input}` +
        (c.expected ? `\n期望：\n${c.expected}` : '') +
        (c.actual !== undefined ? `\n实际：\n${c.actual}` : '');
      el.appendChild(pre);

      box.appendChild(el);
    });
  }

  async function runGenCases() {
    if (!ui || state.genBusy || !state.genCases.length) return;

    const code = ui.code.value;
    if (!code.trim()) {
      setGenStatus('编辑器里没有代码');
      return;
    }

    state.genBusy = true;
    setGenStatus('运行中…');

    let pass = 0;
    let judged = 0;

    for (const c of state.genCases) {
      const hasExpected = !!c.expected.trim();
      if (hasExpected) judged++;

      c.state = 'running';
      renderGen();

      const res = await runOne(
        {
          idx: -1,
          label: c.note || 'AI 数据',
          input: c.input,
          expected: c.expected,
          timeLimit: 2,
          memoryKb: 262144,
        },
        code
      );

      if (res.state === 'error') {
        c.state = 'error';
        c.actual = res.compileOutput || res.stderr || res.message || '出错';
      } else if (!hasExpected) {
        c.state = 'ok';
        c.actual = res.actual ?? '';
      } else if (res.state === 'pass') {
        c.state = 'pass';
        c.actual = res.actual ?? '';
        pass++;
      } else {
        c.state = 'fail';
        c.actual = res.actual ?? '';
      }

      renderGen();
    }

    state.genBusy = false;
    setGenStatus(judged ? `${pass}/${judged} 与 AI 给的期望一致` : '已运行（AI 没给期望值，只能自己看输出）');
  }

  /* ================= 渲染 ================= */

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function kv(label, text, tone) {
    const box = el('div', 'kv' + (tone ? ' ' + tone : ''));
    box.appendChild(el('span', 'k', label));
    box.appendChild(el('pre', null, text));
    return box;
  }

  function renderCases() {
    if (!ui) return;
    const box = ui.cases;
    box.innerHTML = '';

    for (const c of state.cases) {
      const r = state.results.get(c.idx) || { state: 'idle' };

      const item = el('div', 'case');
      item.dataset.state = r.state;

      const line = el('div', 'case-line');

      const badge = el('span', 'badge');
      if (r.state === 'pass') badge.innerHTML = ICON.check;
      else if (r.state === 'fail') badge.innerHTML = ICON.cross;
      else if (r.state === 'error') badge.innerHTML = ICON.cross;
      else badge.innerHTML = ICON.dot;
      line.appendChild(badge);

      line.appendChild(el('span', 'label', c.label));

      const meta = el('span', 'meta');
      if (r.state === 'pass') meta.textContent = `通过${r.timeMs ? ' · ' + r.timeMs + 'ms' : ''}`;
      else if (r.state === 'fail')
        meta.textContent = r.kind === '超时' ? '超时' : `第 ${r.diffLine} 行起不同`;
      else if (r.state === 'error') meta.textContent = r.kind || '错误';
      else if (r.state === 'running') meta.textContent = '运行中';
      line.appendChild(meta);

      // 单独跑这一个用例
      const solo = el('button', 'run-one');
      solo.type = 'button';
      solo.dataset.act = 'run-one';
      solo.dataset.idx = String(c.idx);
      solo.title = '只运行这个用例';
      solo.innerHTML = ICON.play;
      line.appendChild(solo);

      item.appendChild(line);

      if (r.state === 'fail' || r.state === 'error') {
        const detail = el('div', 'detail');

        if (r.compileOutput) detail.appendChild(kv('编译器输出', r.compileOutput, 'bad'));
        if (r.stderr) detail.appendChild(kv('stderr', r.stderr, 'bad'));
        if (r.message && !r.compileOutput) detail.appendChild(kv('说明', r.message, 'bad'));

        if (r.state === 'fail' && r.actual !== undefined) {
          detail.appendChild(kv('期望输出', c.expected || '(空)', 'ok'));
          detail.appendChild(kv('你的输出', r.actual || '(空)', 'bad'));
        }
        if (r.hint) detail.appendChild(el('div', 'hint', r.hint));

        item.appendChild(detail);
      }

      box.appendChild(item);
    }
  }

  /* ================= 启动 ================= */

  async function init() {
    injectPageCSS();

    // 有测试点表格的才是题目页：用例本地就有，直接铺开
    const hasTable = !!document.querySelector('.testcase-table');
    if (hasTable) {
      state.cases = parseCases();
      if (state.cases.length) writeCaseCache(state.cases);
    }

    // 恢复代码草稿（本地读，很快）
    const saved = await new Promise((resolve) => {
      chrome.storage.local.get(storeKey, (d) => resolve((d && d[storeKey]) || null));
    });
    if (saved) {
      if (typeof saved.code === 'string') state.code = saved.code;
      if (saved.lang && LANGS.some((l) => l.key === saved.lang)) state.lang = saved.lang;
    }

    // 题目页自动铺开；其余页面立刻给入口，不等待任何网络请求
    if (hasTable) mountIDE();
    else showPill();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
