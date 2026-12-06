import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const start = SRC.indexOf('const LANG_MATCH');
const end = SRC.indexOf('/* ================= 渲染');
if (start < 0 || end < 0) throw new Error('找不到提交逻辑片段');
const CORE = SRC.slice(start, end);

const { parseVerdict, pickLangOption } = new Function(
  `${CORE}; return { parseVerdict, pickLangOption };`
)();

let pass = 0;
let fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${extra ? '\n      ' + extra : ''}`); }
}

function selectWith(options) {
  const dom = new JSDOM(`<select>${options.map((o) => `<option value="${o.v}">${o.t}</option>`).join('')}</select>`);
  return dom.window.document.querySelector('select');
}

function docWith(bodyHtml) {
  return new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`).window.document;
}

console.log('\n[1] 语言映射：别把 C++ 选成 C');
{
  const sel = selectWith([
    { v: 'C', t: 'C' },
    { v: 'C++', t: 'C++' },
    { v: 'Python3', t: 'Python 3' },
  ]);
  check('c → C', pickLangOption(sel, 'c')?.value === 'C', pickLangOption(sel, 'c')?.value);
  check('cpp → C++', pickLangOption(sel, 'cpp')?.value === 'C++', pickLangOption(sel, 'cpp')?.value);
  check('py3 → Python3', pickLangOption(sel, 'py3')?.value === 'Python3', pickLangOption(sel, 'py3')?.value);
}

console.log('\n[2] 语言映射：C++ 排在 C 前面也不会误选');
{
  const sel = selectWith([
    { v: 'cpp', t: 'C++' },
    { v: 'c', t: 'C' },
  ]);
  check('c 仍然选中 C', pickLangOption(sel, 'c')?.value === 'c', pickLangOption(sel, 'c')?.value);
  check('cpp 选中 C++', pickLangOption(sel, 'cpp')?.value === 'cpp');
}

console.log('\n[3] 语言映射：认不出来就返回 null（不改用户选择）');
{
  const sel = selectWith([{ v: 'pascal', t: 'Pascal' }]);
  check('c 找不到对应项', pickLangOption(sel, 'c') === null);
}

console.log('\n[4] 判题结果解析：全部通过');
{
  const doc = docWith(`
    <table>
      <tr><td>测试用例 1</td><td>答案正确</td></tr>
      <tr><td>测试用例 2</td><td>答案正确</td></tr>
      <tr><td>测试用例 3</td><td>答案正确</td></tr>
    </table>`);
  const v = parseVerdict(doc);
  check('判定为通过', v.ok === true, JSON.stringify(v));
  check('带上了测试点数量', /3/.test(v.label), v.label);
}

console.log('\n[5] 判题结果解析：部分错误');
{
  const doc = docWith(`
    <table>
      <tr><td>测试用例 1</td><td>答案正确</td></tr>
      <tr><td>测试用例 2</td><td>答案错误</td></tr>
    </table>`);
  const v = parseVerdict(doc);
  check('判定为未通过', v.ok === false, JSON.stringify(v));
  check('显示 1/2', /1\/2/.test(v.label), v.label);
}

console.log('\n[6] 判题结果解析：编译错误');
{
  const doc = docWith('<table><tr><td>测试用例 1</td><td>编译错误</td></tr></table>');
  const v = parseVerdict(doc);
  check('判定为未通过', v.ok === false, JSON.stringify(v));
}

console.log('\n[7] 判题结果解析：认不出的页面不谎报成功');
{
  const doc = docWith('<p>提交成功，正在评测中…</p>');
  const v = parseVerdict(doc);
  check('ok 为 null（未知）', v.ok === null, JSON.stringify(v));
  check('文案是"已提交"', v.label === '已提交', v.label);
}

console.log('\n[8] 判题结果解析：正文里的恭喜也能认');
{
  const doc = docWith('<p>恭喜你，答案正确！</p>');
  const v = parseVerdict(doc);
  check('判定为通过', v.ok === true, JSON.stringify(v));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
