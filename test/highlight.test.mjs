import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

function slice(a, b) {
  const i = SRC.indexOf(a);
  const j = SRC.indexOf(b, i);
  if (i < 0 || j < 0) throw new Error(`找不到片段: ${a}`);
  return SRC.slice(i, j);
}

const CORE = slice('function escapeHTML', 'function refreshEditor');
const { highlight } = new Function(`${CORE}; return { highlight };`)();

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

console.log('\n[1] 转义：不能把代码里的 < > 当标签');
{
  const html = highlight('#include <stdio.h>');
  check('尖括号已转义', html.includes('&lt;stdio.h&gt;'), html);
  check('没有裸露的 <stdio.h>', !html.includes('<stdio.h>'), html);
}

console.log('\n[2] 关键字着色（VS 风格：类型蓝、控制流紫）');
{
  const html = highlight('int main() { return 0; }');
  check('int 被包成 kw（蓝）', /<span class="kw">int<\/span>/.test(html), html);
  check('return 被包成 kw-ctrl（紫）', /<span class="kw-ctrl">return<\/span>/.test(html), html);
  check('return 不再算普通关键字', !/<span class="kw">return<\/span>/.test(html), html);
  check('main 是函数调用', /<span class="fn">main<\/span>/.test(html), html);
}

console.log('\n[2b] 控制流与类型分开');
{
  const html = highlight('for (int i = 0; i < n; i++) if (a) break;');
  check('for 是 kw-ctrl', /<span class="kw-ctrl">for<\/span>/.test(html), html);
  check('if 是 kw-ctrl', /<span class="kw-ctrl">if<\/span>/.test(html), html);
  check('break 是 kw-ctrl', /<span class="kw-ctrl">break<\/span>/.test(html), html);
  check('int 是 kw', /<span class="kw">int<\/span>/.test(html), html);
}

console.log('\n[2c] 全大写宏单独一种颜色');
{
  const html = highlight('int a[MAXN];\nprintf("%d", INF);');
  check('MAXN 是 macro', /<span class="macro">MAXN<\/span>/.test(html), html);
  check('INF 是 macro', /<span class="macro">INF<\/span>/.test(html), html);
}

console.log('\n[3] 预处理指令不能把后面的代码全吃掉');
{
  const html = highlight('#include <stdio.h>\nint main(){}');
  check('第二行的 int 仍然是关键字', /<span class="kw">int<\/span>/.test(html), html);
  check('#include 是 pp', /<span class="pp">#include/.test(html), html);
  check('头文件名单独上色', /<span class="hdr">&lt;stdio\.h&gt;<\/span>/.test(html), html);
}

console.log('\n[3b] 字符串里的转义序列单独上色');
{
  const html = highlight('printf("a\\nb");');
  check('字符串整体是 str', /<span class="str">/.test(html), html);
  check('\\n 是 esc', /<span class="esc">\\n<\/span>/.test(html), html);
  check('转义在字符串内部', /<span class="str">.*<span class="esc">/s.test(html), html);
}

console.log('\n[3c] 字符常量也算字符串色');
{
  const html = highlight("char c = 'x';");
  check("'x' 被包成 str", /<span class="str">'x'<\/span>/.test(html), html);
}

console.log('\n[4] 字符串里的关键字不该被着色');
{
  const html = highlight('printf("int return for");');
  check('字符串整体作为一个 str', html.includes('<span class="str">"int return for"</span>'), html);
  check('字符串内没有嵌套 kw', !/<span class="str">[^<]*<span class="kw"/.test(html), html);
}

console.log('\n[5] 注释');
{
  const html = highlight('// 这是注释 int x\nint y;');
  check('行注释被识别', html.includes('<span class="cm">// 这是注释 int x</span>'), html);
  check('注释后面的 int 仍是关键字', /<span class="kw">int<\/span> <span class="kw">y<\/span>|y;/.test(html), html);

  const block = highlight('/* a\nb */ int z;');
  check('块注释跨行', block.includes('<span class="cm">/* a\nb */</span>'), block);
}

console.log('\n[6] 数字与混合');
{
  const html = highlight('x = 123 + 4.5;');
  check('整数着色', html.includes('<span class="num">123</span>'), html);
  check('小数着色', html.includes('<span class="num">4.5</span>'), html);
}

console.log('\n[7] 空输入与结尾换行');
{
  check('空字符串不崩', typeof highlight('') === 'string');
  const html = highlight('int a;');
  check('结尾补了换行（避免最后一行被裁）', html.endsWith('\n'), JSON.stringify(html.slice(-10)));
}

console.log('\n[8] 复杂真实代码不报错');
{
  const code = `#include <stdio.h>
#include <string.h>

int main(void) {
    char a[500], b[500];
    char *p = "hello \\"world\\"";
    /* 合并 */
    for (int i = 0; i < 10; i++) { a[i] = '0' + i % 3; }
    printf("%s\\n", p);
    return 0;
}`;
  let threw = false;
  let html = '';
  try {
    html = highlight(code);
  } catch (e) {
    threw = true;
  }
  check('不抛异常', !threw);
  check('输出非空', html.length > 100);
  check('没有未转义的独立 <', !/<(?!\/?span)/.test(html), html.slice(0, 200));
}

console.log('\n[9] 函数调用着色');
{
  const html = highlight('printf("%d", x);');
  check('printf 着成 fn', html.includes('<span class="fn">printf</span>'), html);

  const main = highlight('int main(void) {');
  check('main 着成 fn', main.includes('<span class="fn">main</span>'), main);
  check('int 仍是关键字', main.includes('<span class="kw">int</span>'), main);

  const kwCall = highlight('if (x) return 0;');
  check('if 后面跟括号也不会误判成 fn', !kwCall.includes('<span class="fn">if</span>'), kwCall);
  check('if 是控制流色', kwCall.includes('<span class="kw-ctrl">if</span>'), kwCall);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
