import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

const start = SRC.indexOf('function insertText');
const end = SRC.indexOf('function wireEditorKeys');
if (start < 0 || end < 0) throw new Error('找不到编辑逻辑片段');
const CORE = SRC.slice(start, end);

const dom = new JSDOM('<textarea></textarea>');
const document = dom.window.document;

/* 用真实的 content.js 代码构造，只注入 ui / onEdit / INDENT */
const build = new Function(
  'ui',
  'onEdit',
  'INDENT',
  `${CORE}; return { insertText, shiftIndent, handleEnter, lineBounds };`
);

const noop = () => {};

function makeEditor(value, selStart, selEnd) {
  const ta = document.querySelector('textarea');
  ta.value = value;
  ta.setSelectionRange(selStart ?? value.length, selEnd ?? selStart ?? value.length);
  const ui = { code: ta };
  return { ta, api: build(ui, noop, '    ') };
}

let pass = 0;
let fail = 0;

function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label}\n      期望 ${e}\n      实际 ${a}`);
  }
}

console.log('\n[1] Tab 缩进：选中多行 → 每行加 4 空格');
{
  const { ta, api } = makeEditor('int a;\nint b;\nint c;', 0, 11);
  api.shiftIndent(false);
  eq('每一行都缩进', ta.value, '    int a;\n    int b;\nint c;');
}

console.log('\n[2] Tab 缩进：整块选中（含末行）');
{
  const text = 'a\nb';
  const { ta, api } = makeEditor(text, 0, text.length);
  api.shiftIndent(false);
  eq('两行都缩进', ta.value, '    a\n    b');
}

console.log('\n[3] Shift+Tab 反缩进');
{
  const { ta, api } = makeEditor('    int a;\n        int b;', 0, 24);
  api.shiftIndent(true);
  eq('去掉最多 4 个空格', ta.value, 'int a;\n    int b;');
}

console.log('\n[4] 反缩进不会吃掉代码本身');
{
  const { ta, api } = makeEditor('int a;', 0, 6);
  api.shiftIndent(true);
  eq('没有缩进就保持不变', ta.value, 'int a;');
}

console.log('\n[5] 回车：普通行沿用当前缩进');
{
  const { ta, api } = makeEditor('int main() {\n    int a;', 25, 25);
  api.handleEnter({ preventDefault: noop });
  eq('新行保留缩进', ta.value, 'int main() {\n    int a;\n    ');
}

console.log('\n[6] 回车：行尾是 { → 自动多缩进一级');
{
  const { ta, api } = makeEditor('if (x) {', 8, 8);
  api.handleEnter({ preventDefault: noop });
  eq('比当前行多 4 空格', ta.value, 'if (x) {\n    ');
}

console.log('\n[7] 回车：光标在 { } 之间 → 展开三行并回到中间');
{
  const src = 'int main() {}';
  const caret = src.indexOf('}'); // 光标落在 } 前面
  const { ta, api } = makeEditor(src, caret, caret);
  api.handleEnter({ preventDefault: noop });
  eq('中间行带缩进、光标停在中间', ta.value, 'int main() {\n    \n}');
  eq('光标在中间行', ta.selectionStart, 'int main() {\n    '.length);
}

console.log('\n[8] 回车：缩进里的括号也识别');
{
  const src = '    if (x) {';
  const { ta, api } = makeEditor(src, src.length, src.length);
  api.handleEnter({ preventDefault: noop });
  eq('基准缩进 + 一级', ta.value, '    if (x) {\n        ');
}

console.log('\n[9] insertText 在光标处插入');
{
  const { ta, api } = makeEditor('ab', 1, 1);
  api.insertText('XY');
  eq('插到中间', ta.value, 'aXYb');
}

console.log('\n[10] insertText 替换选区');
{
  const { ta, api } = makeEditor('abcdef', 1, 4);
  api.insertText('Z');
  eq('选区被替换', ta.value, 'aZef');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
