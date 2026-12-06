import { readFileSync } from 'node:fs';

/* ---------- 载入真实的 background.js（去掉 chrome 监听部分，注入假 chrome） ---------- */
const SRC = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
const cut = SRC.indexOf('/* ---------------- 消息路由');
if (cut < 0) throw new Error('找不到切分点');

const storage = { provider: 'auto', endpoint: 'https://ce.judge0.com' };
const fakeChrome = {
  storage: {
    local: {
      async get(keys) {
        const out = {};
        for (const k of keys) out[k] = storage[k];
        return out;
      },
    },
  },
};

const api = new Function('chrome', `${SRC.slice(0, cut)}; return { runSubmission, LANGS };`)(fakeChrome);
const { runSubmission } = api;

/* ---------- 题面数据（来自真实页面） ---------- */
const CASES = [
  { name: '用例1', input: 'abcdef\nbcefghi\n', expected: 'abbccdeeffghi' },
  { name: '用例2', input: '123456\n789\n', expected: '123456789' },
  { name: '用例3', input: '789\n12345\n', expected: '12345789' },
  { name: '用例4', input: '123456\n123456\n', expected: '112233445566' },
  { name: '用例5（第二行为空）', input: '123456\n', expected: '123456' },
];

/* ---------- 学生解答（这道题的正确写法） ---------- */
const SOLUTION = `#include <stdio.h>
#include <string.h>

int main(void) {
    char a[500], b[500], r[1000];
    if (scanf("%499s", a) != 1) return 0;
    if (scanf("%499s", b) != 1) b[0] = '\\0';

    int i = 0, j = 0, k = 0;
    int la = (int)strlen(a), lb = (int)strlen(b);
    while (i < la && j < lb) {
        r[k++] = (a[i] <= b[j]) ? a[i++] : b[j++];
    }
    while (i < la) r[k++] = a[i++];
    while (j < lb) r[k++] = b[j++];
    r[k] = '\\0';

    printf("%s\\n", r);
    return 0;
}
`;

/* ---------- 故意写错一个版本，验证能抓到 WA ---------- */
const WRONG = `#include <stdio.h>
int main(void){ printf("wrong\\n"); return 0; }
`;

const normalizeText = (s) =>
  String(s == null ? '' : s)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');

/* ---------- 跑 ---------- */

let pass = 0;
let fail = 0;

function check(label, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label}${extra ? '\n      ' + extra : ''}`);
  }
}

console.log('\n[1] 正确解答 → 5 个用例全过');
for (const c of CASES) {
  const r = await runSubmission({
    code: SOLUTION,
    langKey: 'c',
    stdin: c.input,
    timeLimit: 1,
    memoryKb: 65536,
  });

  if (r.error) {
    check(c.name, false, `后端报错: ${r.error} | ${r.detail || ''}`);
    continue;
  }

  const ok = r.status === 'ok' && normalizeText(r.stdout) === normalizeText(c.expected);
  check(
    `${c.name} ${r.provider || ''} ${r.timeMs != null ? r.timeMs + 'ms' : ''}`,
    ok,
    `status=${r.status} 期望=${JSON.stringify(c.expected)} 实际=${JSON.stringify(r.stdout)}`
  );
}

console.log('\n[2] 错误解答 → 应该被判为不一致（证明比对真的在工作）');
{
  const c = CASES[0];
  const r = await runSubmission({
    code: WRONG,
    langKey: 'c',
    stdin: c.input,
    timeLimit: 1,
    memoryKb: 65536,
  });
  const same = r.status === 'ok' && normalizeText(r.stdout) === normalizeText(c.expected);
  check('错误输出不会误判为通过', !same, `status=${r.status} stdout=${JSON.stringify(r.stdout)}`);
}

console.log('\n[3] 编译错误 → 应该被识别为 compile_error');
{
  const r = await runSubmission({
    code: 'int main() { this is not C }',
    langKey: 'c',
    stdin: '',
    timeLimit: 1,
    memoryKb: 65536,
  });
  check('识别为 compile_error', r.status === 'compile_error', `实际 status=${r.status} ${r.detail || ''}`);
  check('带回编译器错误信息', !!(r.compileOutput && r.compileOutput.length > 5), `compileOutput=${JSON.stringify((r.compileOutput || '').slice(0, 80))}`);
}

console.log('\n[4] 死循环 → 应该被识别为 timeout');
{
  const r = await runSubmission({
    code: '#include <stdio.h>\nint main(){ for(;;); }',
    langKey: 'c',
    stdin: '',
    timeLimit: 1,
    memoryKb: 65536,
  });
  check('识别为 timeout', r.status === 'timeout', `实际 status=${r.status}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
