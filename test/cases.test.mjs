import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const start = SRC.indexOf('const cmid =');
const end = SRC.indexOf('/* ================= 代码高亮');
if (start < 0 || end < 0) throw new Error('找不到切分点');
const CORE = SRC.slice(start, end);

const TABLE = `<div class="testcase-table"><table><tbody>
  <tr>
    <td class="cell c0">测试用例 1</td>
    <td class="programming-io cell c1"><div><ol><li><span>1 2↵</span></li></ol></div></td>
    <td class="programming-io cell c2"><div><ol><li><span>3↵</span></li></ol></div></td>
    <td class="cell c3">1秒</td><td class="cell c4">64M</td><td class="cell c5">0</td>
  </tr>
</tbody></table></div>`;

const PAGE_WITH_TABLE = `<!doctype html><html><body class="cmid-545463">${TABLE}</body></html>`;
const PAGE_WITHOUT_TABLE = `<!doctype html><html><body class="cmid-545463"><form>提交页</form></body></html>`;

function makeEnv({ hasTable, cached = null, fetchImpl }) {
  const dom = new JSDOM(hasTable ? PAGE_WITH_TABLE : PAGE_WITHOUT_TABLE);
  const key = 'lx-cases:545463';

  const chrome = {
    storage: {
      local: {
        get: (_k, cb) => cb(cached ? { [key]: cached } : {}),
        set: () => {},
      },
    },
  };
  const location = { search: '?id=545463' };

  const factory = new Function(
    'document', 'chrome', 'fetch', 'location', 'DOMParser',
    `${CORE}; return { loadCases, parseCases, caseId };`
  );

  return factory(dom.window.document, chrome, fetchImpl, location, dom.window.DOMParser);
}

let pass = 0;
let fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${extra ? '\n      ' + extra : ''}`); }
}

console.log('\n[1] 题目页：直接读页面上的表格，不发请求');
{
  let called = 0;
  const api = makeEnv({
    hasTable: true,
    fetchImpl: async () => { called++; return { ok: true, text: async () => '' }; },
  });
  const cases = await api.loadCases();
  check('读到 1 个用例', cases.length === 1, JSON.stringify(cases));
  check('输入解析正确', cases[0]?.input === '1 2');
  check('期望输出正确', cases[0]?.expected === '3');
  check('没有发起多余请求', called === 0, `called=${called}`);
}

console.log('\n[2] 提交页（没有表格）：回题目页抓取');
{
  let url = '';
  const api = makeEnv({
    hasTable: false,
    fetchImpl: async (u) => {
      url = u;
      return { ok: true, text: async () => PAGE_WITH_TABLE };
    },
  });
  const cases = await api.loadCases();
  check('仍然拿到用例', cases.length === 1, JSON.stringify(cases));
  check('请求的是题目页', url === '/mod/programming/view.php?id=545463', url);
  check('内容正确', cases[0]?.expected === '3');
}

console.log('\n[3] 有缓存：直接用缓存，不再请求');
{
  let called = 0;
  const api = makeEnv({
    hasTable: false,
    cached: {
      cases: [{ idx: 0, label: '缓存用例', input: '9 9', expected: '18', timeLimit: 1, memoryKb: 65536 }],
      savedAt: Date.now(),
    },
    fetchImpl: async () => { called++; return { ok: true, text: async () => '' }; },
  });
  const cases = await api.loadCases();
  check('用了缓存', cases.length === 1 && cases[0].label === '缓存用例', JSON.stringify(cases));
  check('没有发请求', called === 0);
}

console.log('\n[4] 缓存过期：忽略缓存重新拉');
{
  let called = 0;
  const api = makeEnv({
    hasTable: false,
    cached: { cases: [{ idx: 0, label: '旧' }], savedAt: Date.now() - 7200e3 },
    fetchImpl: async () => { called++; return { ok: true, text: async () => PAGE_WITH_TABLE }; },
  });
  const cases = await api.loadCases();
  check('重新拉了', called === 1);
  check('拿到新数据', cases[0]?.label === '测试用例 1', JSON.stringify(cases));
}

console.log('\n[5] 网络失败：优雅降级为空，不抛异常');
{
  const api = makeEnv({
    hasTable: false,
    fetchImpl: async () => { throw new Error('offline'); },
  });
  let threw = false;
  let cases = null;
  try { cases = await api.loadCases(); } catch { threw = true; }
  check('没有抛异常', !threw);
  check('返回空数组', Array.isArray(cases) && cases.length === 0);
}

console.log('\n[6] 请求返回非 200');
{
  const api = makeEnv({
    hasTable: false,
    fetchImpl: async () => ({ ok: false, status: 404, text: async () => 'not found' }),
  });
  const cases = await api.loadCases();
  check('返回空数组', Array.isArray(cases) && cases.length === 0);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
