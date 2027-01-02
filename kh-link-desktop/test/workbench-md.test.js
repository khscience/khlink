'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const md = require('../src/workbench-md.js');

test('renderMarkdown escapes raw HTML to prevent XSS while rendering formatting', () => {
  const html = md.renderMarkdown('Hello **world** <script>alert(1)</script> and `inline`');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<strong>world</strong>'));
  assert.ok(html.includes('<code class="wb-inline-code">inline</code>'));
});

test('renderMarkdown renders fenced code blocks with copy payload and blocks javascript: links', () => {
  const input = [
    '# Title',
    '',
    '[bad](javascript:alert(1)) and [good](https://example.com)',
    '',
    '```js',
    'const x = "<tag>";',
    '```',
  ].join('\n');
  const html = md.renderMarkdown(input);
  assert.ok(html.includes('<h2 class="wb-h wb-h1">Title</h2>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('href="https://example.com"'));
  assert.ok(html.includes('data-copy-code='));
  assert.ok(html.includes('&lt;tag&gt;'));
});

test('renderMarkdown turns Windows file paths in backticks into clickable path pills and renders tables', () => {
  const input = [
    'See `I:\\work\\fengzhu-agent-bridge\\README.md`.',
    '',
    '| Agent | Mode |',
    '| --- | --- |',
    '| Codex | 后台 |',
  ].join('\n');
  const html = md.renderMarkdown(input);
  assert.ok(html.includes('data-open-path="I:\\work\\fengzhu-agent-bridge\\README.md"'));
  assert.ok(html.includes('<table class="wb-table">'));
  assert.ok(html.includes('<td>Codex</td>'));
});

test('projectLabel and relativeTime format cleanly', () => {
  assert.equal(md.projectLabel('I:\\work\\fengzhu-agent-bridge\\'), 'fengzhu-agent-bridge');
  assert.equal(md.projectLabel(''), '默认目录');
  assert.equal(md.relativeTime(10_000, 20_000), '刚刚');
  assert.equal(md.relativeTime(0, 120_000), '');
  assert.equal(md.relativeTime(100_000, 100_000 + 5 * 60_000), '5 分钟前');
});

test('renderMarkdown turns file:// links with line ranges and relative file paths into clickable preview triggers', () => {
  const input = 'Edit [workbench.css](file:///i:/work/fengzhu-agent-bridge/kh-link-desktop/src/workbench.css#L2393-L2419) and `kh-link-desktop/src/workbench.js:42`.';
  const html = md.renderMarkdown(input);
  assert.ok(html.includes('class="wb-file-link"'));
  assert.ok(html.includes('data-open-path="i:/work/fengzhu-agent-bridge/kh-link-desktop/src/workbench.css"'));
  assert.ok(html.includes('data-line-start="2393"'));
  assert.ok(html.includes('data-line-end="2419"'));
  assert.ok(html.includes('data-open-path="kh-link-desktop/src/workbench.js"'));
  assert.ok(html.includes('data-line-start="42"'));
});

test('delivery links keep their Chinese labels and absolute targets in both message renderers', () => {
  const base = 'I:/work/fengzhu-agent-bridge/releases/local-trials/';
  const links = [
    ['下载 APK', 'khLink-0.3.38-433-workbench.apk'],
    ['查看右上角加号', 'khLink-0.3.38-phone-toolbar.png'],
    ['查看居中浮窗', 'khLink-0.3.38-phone-codex.png'],
  ];
  const input = links.map(([label, name]) => `[${label}](${base}${name})`).join(' · ');
  for (const render of [md.renderMarkdown, md.formatInline]) {
    const html = render(input);
    assert.equal((html.match(/data-open-path=/g) || []).length, 3);
    assert.doesNotMatch(html, /href=/);
    for (const [label, name] of links) {
      assert.ok(html.includes(`data-open-path="${base}${name}"`));
      assert.ok(html.includes(`<span>${label}</span></button>`));
    }
  }
});

test('local link targets decode paths, preserve line numbers and exclude nonlocal targets', () => {
  const html = md.renderMarkdown([
    '[报告](<I:/文档/测试 A (1).md:8>)',
    String.raw`[代码](D:\项目\main.js#L10-L12)`,
    '[路径](/i:/文档/A%20B.png)', '[文件](/mnt/data/附件.png)',
    '[文档](https://example.com/文档)',
  ].join(' '));
  assert.match(html, /data-open-path="I:\/文档\/测试 A \(1\)\.md" data-line-start="8" data-line-end="8"/);
  assert.ok(html.includes(String.raw`data-open-path="D:\项目\main.js" data-line-start="10" data-line-end="12"`));
  assert.ok(html.includes('data-open-path="i:/文档/A B.png"'));
  assert.ok(html.includes('data-open-path="/mnt/data/附件.png"'));
  assert.ok(html.includes('data-external-url="https://example.com/'));
  for (const url of ['//server/share/a.png', 'file://server/share/a.png', 'file:////server/share/a.png', 'I://server/share', 'x:custom', 'I:/unsafe%00file.png', 'I:/file.txt:stream']) {
    assert.doesNotMatch(md.renderMarkdown(`[链接](${url})`), /data-open-path=|data-external-url=/);
  }
});

test('document previews render relative pictures and keep linked images inside their original link', () => {
  const input = '![](images/%E5%B0%81%E9%9D%A2.png)\n\n[![结果](../result.jpg)](https://example.com/article)';
  assert.doesNotMatch(md.renderMarkdown(input), /<img/);
  const preview = md.renderMarkdown(input, { documentImages: true });
  assert.match(preview, /data-document-image="images\/封面.png" alt="封面.png"/);
  assert.match(preview, /<a [^>]+><img [^>]*data-document-image="\.\.\/result.jpg"[^>]*><\/a>/);
  for (const src of ['https://example.com/p.png', 'file:///C:/p.png', 'I:/private/p.png', '/mnt/data/p.png', '//host/p.png', '%2Froot.png', 'code.svg']) {
    assert.doesNotMatch(md.renderMarkdown(`![图](${src})`, { documentImages: true }), /<img/);
  }
});

test('CC outlines keep numbered parents, nested bullet lists, and project-relative references', () => {
  const html = md.renderMarkdown([
    '6. **接入**', '   - 设置', '   - 运行',
    '7. **设计**', '   - 检查', '8. 对账', '9. 总结', '',
    '[文章](article/中文文章.md) · [配图](article/images/)',
  ].join('\n'));
  assert.match(html, /<ol start="6" class="wb-list wb-olist">/);
  assert.equal((html.match(/<ol[ >]/g) || []).length, 1);
  assert.equal((html.match(/<ul[ >]/g) || []).length, 2);
  assert.match(html, /<\/ul>\s*<\/li>\s*<li><strong>设计/);
  assert.match(html, /data-open-path="article\/中文文章.md"/);
  assert.match(html, /data-open-path="article\/images\/"/);
  assert.equal(md.relativeTime(1, 50001), '刚刚');
});

test('renderMarkdown highlights code blocks safely, fixes CJK punctuation bold, and renders GFM task lists', () => {
  const input = [
    '这里是**“核心结论”**说明与`code`混排。',
    '',
    '- [x] **中文标点加粗修复**：像**“核心结论”**和**（重点说明）**都能稳定加粗',
    '- [ ] 待验证阅读主题',
    '',
    '```python',
    '# comment <script>',
    'def compute(n=42):',
    '    return "ok" if n > 0 else None',
    '```',
  ].join('\n');
  const html = md.renderMarkdown(input);
  assert.ok(html.includes('<strong>“核心结论”</strong>'));
  assert.ok(html.includes('<strong>中文标点加粗修复</strong>：像<strong>“核心结论”</strong>和<strong>（重点说明）</strong>都能稳定加粗'));
  assert.ok(!html.includes('**'));
  assert.ok(html.includes('class="wb-task-li"'));
  assert.ok(html.includes('class="wb-task-box is-checked"'));
  assert.ok(html.includes('class="wb-task-box"'));
  assert.ok(html.includes('class="wb-code-dots"'));
  assert.ok(html.includes('<span class="hljs-keyword">def</span>'));
  assert.ok(html.includes('<span class="hljs-function">compute</span>'));
  assert.ok(html.includes('<span class="hljs-number">42</span>'));
  assert.ok(html.includes('<span class="hljs-string">&quot;ok&quot;</span>'));
  assert.ok(html.includes('<span class="hljs-comment"># comment &lt;script&gt;</span>'));
  assert.ok(!html.includes('<script>'));
});

test('renderMarkdown turns Codex file citation directives into clickable file cards and inline links while ignoring code', () => {
  const xlsxPath = 'I:/qmt5/code/research/布鲁斯年度收益及回撤_20261215/outputs/01a27db1/布鲁斯策略收益与回撤.xlsx';
  const input = [
    '完整的逐年收益、最大回撤发生日期、恢复日期及盘中风险对照，我都整理进了 Excel。',
    '',
    `:codex-file-citation{path="${xlsxPath}" artifact_kind="workbook" purpose="output"}`,
    '',
    '也可直接查看 :codex-file-citation{path="I:/qmt5/report.docx" artifact_kind="document" page_number="4"} 或 :codex-followup[展开详情]{prompt="展开详情"}。',
    '代码里保留原文：`:codex-file-citation{path="I:/ignore.xlsx"}`',
    '',
    '```markdown',
    ':codex-file-citation{path="I:/fenced.xlsx" artifact_kind="workbook"}',
    '```',
  ].join('\n');
  const html = md.renderMarkdown(input);
  assert.ok(html.includes('class="wb-file-card is-excel"'));
  assert.ok(html.includes(`data-open-path="${xlsxPath}"`));
  assert.ok(html.includes('<strong class="wb-file-card-name">布鲁斯策略收益与回撤.xlsx</strong>'));
  assert.ok(html.includes('<small class="wb-file-card-sub">Excel</small>'));
  assert.ok(html.includes('<span class="wb-file-card-act">打开</span>'));
  assert.ok(!html.includes('<p class="wb-p"><div class="wb-file-card-wrap">'));
  assert.ok(html.includes('data-open-path="I:/qmt5/report.docx"'));
  assert.ok(html.includes('report.docx (第 4 页)'));
  assert.ok(html.includes('展开详情'));
  assert.ok(!html.includes('codex-followup'));
  assert.ok(html.includes('data-open-path="I:/ignore.xlsx"') === false);
  assert.ok(html.includes(':codex-file-citation{path=&quot;I:/ignore.xlsx&quot;}'));
  assert.ok(html.includes('I:/fenced.xlsx'));
  assert.ok(!html.includes('data-open-path="I:/fenced.xlsx"'));

  const inline = md.formatInline('见 :codex-file-citation{path="I:/a/表.xlsx" sheet="总览" range="B2"}');
  assert.ok(inline.includes('data-open-path="I:/a/表.xlsx"'));
  assert.ok(inline.includes('表.xlsx (总览 · B2)'));
});

test('paths on a Mac become file links, including external disks', () => {
  for (const path of ['/Users/me/out/a.pdf', '/Volumes/disk/a.pdf', '/private/tmp/a.pdf']) {
    assert.match(md.renderMarkdown(`\`${path}\``), /wb-path-pill/, path);
    assert.match(md.renderMarkdown(`[a](${path})`), /wb-file-link/, path);
  }
  for (const path of ['/Users/me/图表 1.png', 'I:/a/图表 1.png']) assert.match(md.renderMarkdown(`\`${path}\``), /wb-path-pill/, path);
  for (const text of ['/home/me/my folder', 'C:/Program Files']) assert.doesNotMatch(md.renderMarkdown(`\`${text}\``), /wb-path-pill/, text);
});

test('mobile group links keep remote home filenames intact without linking folders', () => {
  const file = require.resolve('../src/workbench-md.js');
  const mobile = { document: { body: { classList: { contains: name => name === 'mobile-wb' } } },
    markdownit: require('../src/vendor/markdown-it-15.0.3.min.js') };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(file, 'utf8'), { window: mobile });
  const render = text => mobile.KhWorkbenchMd.renderMarkdown('`' + text + '`');
  for (const path of ['~/Documents/图表 1.png', '~/Desktop/a.pdf', '~/.config/notes.md', '~/README']) {
    assert.ok(render(path).includes('data-open-path="' + path + '"'), path);
  }
  for (const path of ['~/', '~/Documents', '~//share/a.txt', '~other/home.md', '~/MyApp.app']) {
    assert.doesNotMatch(render(path), /data-open-path/, path);
  }
});

test('attachmentNotes names sent files and leaves the user\'s own paths alone', () => {
  const id = '3c1c407c-2155-4b43-a761-ed68203b1b0f';
  assert.equal(md.attachmentNotes(`看看\n\n[风筑附件] 清单.txt (59 bytes)\n附件编号：${id}`), '看看\n\n附件：清单.txt（59 B）');
  assert.equal(md.attachmentNotes(`[风筑附件] 清单.txt (2048 bytes)\r\n路径：C:\\Temp\\FengzhuAgentBridge\\uploads\\t\\${id}-清单.txt`), '附件：清单.txt（2.0 KB）');
  assert.equal(md.attachmentNotes(`[khLink 图片附件] a.jpg\n附件编号：${id}\n\n[khLink 图片附件] b.jpg\n附件编号：${id}`), '图片：a.jpg\n\n图片：b.jpg');
  const own = '[附件] 说明.txt\n路径：C:\\Users\\test\\说明.txt';
  assert.equal(md.attachmentNotes(own), own);
  assert.equal(md.attachmentNotes(undefined), '');
});
