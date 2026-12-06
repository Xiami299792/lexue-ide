import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const start = SRC.indexOf('const CN_NUM');
const end = SRC.indexOf('/* ================= 比对');
if (start < 0 || end < 0) throw new Error('找不到解析器片段');

const { parseInputSpec, sampleInput, specSummary } = new Function(
  `${SRC.slice(start, end)}; return { parseInputSpec, sampleInput, specSummary };`
)();

let pass = 0;
let fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${extra ? '\n      ' + extra : ''}`); }
}

console.log('\n[1] 真实题面：一行两个整数 + 取值范围');
{
  const spec = parseInputSpec('输入：一行两个整数 n m，约定 0 ≤ n ≤ 10^12，1 ≤ m ≤ 100。');
  check('认出 n m', JSON.stringify(spec.vars) === '["n","m"]', JSON.stringify(spec.vars));
  check('n 上界 10^12', spec.ranges.n?.[1] === 1e12, String(spec.ranges.n?.[1]));
  check('m 下界 1', spec.ranges.m?.[0] === 1, String(spec.ranges.m?.[0]));
  check('摘要可读', /n∈\[0,1000000000000\]/.test(specSummary(spec)), specSummary(spec));
}

console.log('\n[2] 「n 个整数」');
{
  const spec = parseInputSpec('输入：第一行一个整数 n（1 ≤ n ≤ 1000），第二行 n 个整数。');
  check('形状 array', spec.shape === 'array', spec.shape);
  check('长度变量 n', spec.countVar === 'n', spec.countVar);
}

console.log('\n[3] 「接下来 n 行，每行两个整数」');
{
  const spec = parseInputSpec('输入：第一行一个整数 n（1≤n≤500），接下来 n 行，每行两个整数 a b。');
  check('形状 rows', spec.shape === 'rows', spec.shape);
  check('每行 2 个', spec.perRow === 2, String(spec.perRow));
}

console.log('\n[4] 采样：大范围不能放飞');
{
  const spec = parseInputSpec('输入：一行两个整数 n m，约定 0 ≤ n ≤ 10^12，1 ≤ m ≤ 100。');
  let maxN = 0;
  for (let i = 1; i <= 60; i++) {
    const first = sampleInput(spec, i).trim().split('\n')[0];
    maxN = Math.max(maxN, Number(first.split(' ')[0]));
  }
  check('n 始终是小数据', maxN <= 40, `max=${maxN}`);
}

console.log('\n[5] 采样：可复现，且换种子会变');
{
  const spec = parseInputSpec('输入：一行两个整数 n m，约定 0 ≤ n ≤ 100，1 ≤ m ≤ 100。');
  check('同种子一致', sampleInput(spec, 7) === sampleInput(spec, 7));
  check('换种子不同', sampleInput(spec, 7) !== sampleInput(spec, 8));
}

console.log('\n[6] 采样：多行形状对得上');
{
  const arr = parseInputSpec('输入：第一行一个整数 n（1 ≤ n ≤ 10），第二行 n 个整数。');
  const lines = sampleInput(arr, 3).trim().split('\n');
  const n = Number(lines[0].trim());
  check('两行', lines.length === 2, JSON.stringify(lines));
  check('第二行个数 = n', lines[1].trim().split(/\s+/).length === n, `n=${n} line=${lines[1]}`);

  const rows = parseInputSpec('输入：第一行一个整数 n（1≤n≤10），接下来 n 行，每行两个整数 a b。');
  const rl = sampleInput(rows, 5).trim().split('\n');
  const rn = Number(rl[0].trim());
  check('行数 = n + 1', rl.length === rn + 1, `n=${rn} lines=${rl.length}`);
  check('每行两个数', rl.slice(1).every((l) => l.trim().split(/\s+/).length === 2));
}

console.log('\n[7] 认不出来要老实说');
{
  const spec = parseInputSpec('请输出 Hello World。');
  check('没有变量', spec.vars.length === 0);
  check('摘要为空', specSummary(spec) === '', JSON.stringify(specSummary(spec)));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
