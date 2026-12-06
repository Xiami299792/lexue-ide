import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

/* ---------- 从真实源码里抽出纯函数，避免测试跑的是"复制版" ---------- */
function slice(startMarker, endMarker) {
  const a = SRC.indexOf(startMarker);
  const b = SRC.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error(`找不到片段: ${startMarker} / ${endMarker}`);
  return SRC.slice(a, b);
}

const PARSER_SRC = slice('const NEWLINE_MARK', '/* ================= 比对');
const COMPARE_SRC = slice('function normalizeText', '/* ================= 与后台通信');

/* ---------- 复刻乐学真实结构（摘自 v2 侦察输出的主内容区 HTML） ---------- */
const HTML = `<!doctype html><html><body>
<div class="box py-3 testcase-table"><table class="generaltable">
<thead><tr>
  <th class="header c0">&nbsp;</th>
  <th class="header c1 programming-io">测试输入</th>
  <th class="header c2 programming-io">期待的输出</th>
  <th class="header c3">时间限制</th>
  <th class="header c4">内存限制</th>
  <th class="header c5 lastcol">额外进程</th>
</tr></thead>
<tbody>
<tr class="">
  <td class="cell c0">测试用例 1</td>
  <td class="programming-io cell c1"><a class="showasplaintext small">以文本方式显示</a>
    <div><ol><li><span>abcdef↵</span></li><li><span>bcefghi↵</span></li></ol></div></td>
  <td class="programming-io cell c2"><a class="showasplaintext small">以文本方式显示</a>
    <div><ol><li><span>abbccdeeffghi↵</span></li></ol></div></td>
  <td class="cell c3">1秒</td><td class="cell c4">64M</td><td class="cell c5 lastcol">0</td>
</tr>
<tr class="">
  <td class="cell c0">测试用例 2</td>
  <td class="programming-io cell c1"><div><ol><li><span>123456↵</span></li><li><span>789↵</span></li></ol></div></td>
  <td class="programming-io cell c2"><div><ol><li><span>123456789↵</span></li></ol></div></td>
  <td class="cell c3">2秒</td><td class="cell c4">128M</td><td class="cell c5 lastcol">0</td>
</tr>
<tr class="">
  <td class="cell c0">测试用例 3</td>
  <td class="programming-io cell c1"><div><ol><li><span>789↵</span></li><li><span>12345↵</span></li></ol></div></td>
  <td class="programming-io cell c2"><div><ol><li><span>12345789↵</span></li></ol></div></td>
  <td class="cell c3">1秒</td><td class="cell c4">64M</td><td class="cell c5 lastcol">0</td>
</tr>
<tr class="">
  <td class="cell c0">测试用例 4</td>
  <td class="programming-io cell c1"><div><ol><li><span>123456↵</span></li><li><span>123456↵</span></li></ol></div></td>
  <td class="programming-io cell c2"><div><ol><li><span>112233445566↵</span></li></ol></div></td>
  <td class="cell c3">1秒</td><td class="cell c4">64M</td><td class="cell c5 lastcol">0</td>
</tr>
<tr class="lastrow">
  <td class="cell c0">测试用例 5</td>
  <td class="programming-io cell c1"><div><ol><li><span>123456↵</span></li><li><span>↵</span></li></ol></div></td>
  <td class="programming-io cell c2"><div><ol><li><span>123456↵</span></li></ol></div></td>
  <td class="cell c3">1秒</td><td class="cell c4">64M</td><td class="cell c5 lastcol">0</td>
</tr>
</tbody></table></div>
</body></html>`;

const dom = new JSDOM(HTML);
const { document } = dom.window;

/* ---------- 用真实源码构造测得的函数 ---------- */
const parseCases = new Function('document', `${PARSER_SRC}; return parseCases;`)(document);

const helpers = new Function(
  `${COMPARE_SRC}; return { normalizeText, firstDiffLine };`
)();
const { normalizeText, firstDiffLine } = helpers;

/* ---------- 断言 ---------- */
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

const cases = parseCases();

console.log('\n[1] 用例解析');
eq('数量', cases.length, 5);
eq('用例1 输入', cases[0].input, 'abcdef\nbcefghi');
eq('用例1 期望输出', cases[0].expected, 'abbccdeeffghi');
eq('用例2 输入', cases[1].input, '123456\n789');
eq('用例3 期望', cases[2].expected, '12345789');
eq('用例4 期望', cases[3].expected, '112233445566');
eq('用例5 输入（第二行为空）', cases[4].input, '123456\n');
eq('用例5 期望', cases[4].expected, '123456');
eq('时限', cases[0].timeLimit, 1);
eq('内存 KB', cases[0].memoryKb, 65536);
eq('用例2 时限（非默认值，确实读到了）', cases[1].timeLimit, 2);
eq('用例2 内存（非默认值，确实读到了）', cases[1].memoryKb, 131072);
eq('标签', cases[0].label, '测试用例 1');

console.log('\n[2] 输出比对');
eq('忽略末尾换行', normalizeText('abbccdeeffghi\n'), 'abbccdeeffghi');
eq('忽略行尾空格', normalizeText('a  \nb\t'), 'a\nb');
eq('保留中间空行', normalizeText('a\n\nb'), 'a\n\nb');
eq('CRLF 归一', normalizeText('a\r\nb'), 'a\nb');
eq('相同则无差异行', firstDiffLine('123456789', '123456789\n'), 0);
eq('第2行不同', firstDiffLine('123456789', '123456780'), 1);
eq('多行定位', firstDiffLine('a\nb\nc', 'a\nb\nx'), 3);
eq('少一行也算差异', firstDiffLine('a\nb', 'a'), 2);

console.log('\n[3] 多行输入拼接（送进 stdin 的形式）');
const stdin = cases[0].input.endsWith('\n') ? cases[0].input : cases[0].input + '\n';
eq('用例1 stdin', stdin, 'abcdef\nbcefghi\n');
const stdin5 = cases[4].input.endsWith('\n') ? cases[4].input : cases[4].input + '\n';
eq('用例5 stdin', stdin5, '123456\n');

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
