const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');

test('the Chinese label table loads in Windows PowerShell (no case-duplicate keys)', () => {
  const table = JSON.parse(fs.readFileSync(path.join(SCRIPTS, 'antigravity-zh.json'), 'utf8'));
  const lower = Object.keys(table.exact).map((key) => key.toLowerCase());
  assert.equal(new Set(lower).size, lower.length);
  for (const key of ['Send message', 'Stop Task', 'View Usage', 'Weekly limit', '5h limit', 'Message input', 'Pin conversation']) {
    assert.ok(table.exact[key]?.length, key);
  }
});

test('localized Antigravity names are read back as the English the script matches', { skip: process.platform !== 'win32' }, (t) => {
  const source = fs.readFileSync(path.join(SCRIPTS, 'antigravity-send.ps1'), 'utf8');
  const start = source.indexOf('$script:zhToEn = @{}');
  const end = source.indexOf("# The element's accessible name in English");
  assert.ok(start > 0 && end > start);
  const cases = {
    '每周限额': 'Weekly limit',
    '5 小时限额': '5h limit',
    '剩余 84%': '84% left',
    '84% 剩余': '84% left',
    '% 剩余': '% left',
    '将在 6 天 15 小时后重置': 'Resets in 6d 15h',
    '每周限额，将在 5 天 14 小时后重置': 'Weekly limit, resets in 5d 14h',
    '选择模型，当前：Gemini 3 Pro': 'Select model, current: Gemini 3 Pro',
    '查看全部（12）': 'See all (12)',
    '查看用量': 'View Usage',
    '发送消息': 'Send message',
    '停止任务': 'Stop Task',
    '置顶对话': 'Pin conversation',
    '默认': 'Default',
    'Gemini 模型': 'Gemini Models',
    'Claude Sonnet 4.6 不可用': 'Claude Sonnet 4.6 Unavailable',
    // English and ordinary titles pass through unchanged.
    'Weekly limit': 'Weekly limit',
    '我的对话：标题': '我的对话：标题',
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-zh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const table = path.join(SCRIPTS, 'antigravity-zh.json').replace(/\\/g, '/');
  const inputs = Object.keys(cases);
  const ps = source.slice(start, end).replace("(Join-Path $PSScriptRoot 'antigravity-zh.json')", `'${table}'`)
    + `\n$out = @(); foreach ($x in @(${inputs.map((x) => `'${x}'`).join(',')})) { $out += (To-English $x) }\n`
    + `[System.IO.File]::WriteAllText('${path.join(dir, 'out.json').replace(/\\/g, '/')}', ($out | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))\n`;
  const file = path.join(dir, 'case.ps1');
  fs.writeFileSync(file, `﻿${ps}`, 'utf8');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, timeout: 60_000 });
  const got = JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'));
  inputs.forEach((input, i) => assert.equal(got[i], cases[input], input));
});

const LEVELS = ['Low', 'Medium', 'High', 'Extra High'];
const ROWS = {
  'Gemini Neon High': ['Gemini Neon', 'High'],
  'Gemini Neon Extra High': ['Gemini Neon', 'Extra High'],
  'Gemini Carbon Medium For your hardest, long-horizon tasks': ['Gemini Carbon', 'Medium'],
  'Gemini Hydrogen Low The High speed precursor': ['Gemini Hydrogen', 'Low'],
  'Claude Opus 5.5': ['Claude Opus 5.5', ''],
};

test('model rows with a level and a description are read as the plain model', () => {
  const { antigravityCatalog, cleanDesktopCatalog } = require('../src/backends/antigravity-sync');
  const ad = 'Google AI Ultra Upgrade for highest rate limits Upgrade (opens in your browser)';
  const shaped = antigravityCatalog({ models: [...Object.keys(ROWS).map((name) => ({ name, levels: LEVELS })), { name: ad }, { name: 'Google AI Ultra 升级即可获享最高速率限制 升级 （在浏览器中打开）' }], model: 'Gemini Carbon Medium', permissions: [] });
  assert.deepEqual(shaped.catalog.groups[0].models.map((model) => model.name), Object.values(ROWS).map(([name]) => name));
  assert.deepEqual([shaped.settings.model, shaped.settings.effort], ['antigravity/Gemini Carbon', 'Medium']);
  // A list saved by an earlier version is cleaned when it is read.
  const efforts = LEVELS.map((id) => ({ id, name: id }));
  const dirty = 'Gemini Hydrogen Medium The precursor to Helium for speed and efficiency';
  const saved = cleanDesktopCatalog({ catalog: { groups: [{ id: 'antigravity', models: [{ id: 'Gemini Neon', name: 'Gemini Neon', reasoning: { efforts, defaultEffort: 'High' } },
    { id: dirty, name: dirty, reasoning: { efforts, defaultEffort: '' } }, { id: ad, name: ad }] }], default: { provider: 'antigravity', model: 'Gemini Hydrogen Medium' } } });
  assert.deepEqual(saved.catalog.groups[0].models.map((model) => [model.id, model.reasoning.defaultEffort]), [['Gemini Neon', 'High'], ['Gemini Hydrogen', 'Medium']]);
  assert.equal(saved.catalog.default.model, 'Gemini Hydrogen');
  assert.equal(cleanDesktopCatalog(null), null);
});

test('the menus of a localized Antigravity are read as models, levels and permissions', { skip: process.platform !== 'win32' }, (t) => {
  const source = fs.readFileSync(path.join(SCRIPTS, 'antigravity-send.ps1'), 'utf8');
  const cut = (from, to) => { const a = source.indexOf(from); const b = source.indexOf(to, a); assert.ok(a > 0 && b > a, from); return source.slice(a, b); };
  const cases = {
    '请求审查 在沙箱中运行命令；执行敏感操作前先询问。': 'Request Review 在沙箱中运行命令；执行敏感操作前先询问。',
    '自动 来自设置 自动决定是否运行命令。': 'Auto Default 自动决定是否运行命令。',
    '极速 无限制运行所有命令。': 'Turbo 无限制运行所有命令。',
    '极速': 'Turbo', '极高': 'Extra High', '低': 'Low',
    'Gemini Neon 高 新': 'Gemini Neon High New',
    'Orchestrator Gemini Neon 高 新功能': 'Orchestrator Gemini Neon High New',
    'Gemini Carbon 中 For your hardest, long-horizon tasks': 'Gemini Carbon Medium For your hardest, long-horizon tasks',
    'Claude Opus 5.5 极高': 'Claude Opus 5.5 Extra High',
    'Gemini Neon High': 'Gemini Neon High',
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-menu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json').replace(/\\/g, '/');
  const table = path.join(SCRIPTS, 'antigravity-zh.json').replace(/\\/g, '/');
  const ps = [cut('$script:zhToEn = @{}', "# The element's accessible name in English").replace("(Join-Path $PSScriptRoot 'antigravity-zh.json')", `'${table}'`),
    cut('$script:agPresets =', '\n'), cut('function Menu-Text', 'function Menu-Items'),
    `$out = @(${Object.keys(cases).map((x) => `'${x}'`).join(',')}) | ForEach-Object { Menu-Text (To-English $_) }`,
    `[System.IO.File]::WriteAllText('${out}', (@($out) | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))`].join('\n');
  const file = path.join(dir, 'case.ps1');
  fs.writeFileSync(file, `\uFEFF${ps}`, 'utf8');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, timeout: 60_000 });
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), Object.values(cases));
});

test('the script splits the same model rows when it chooses one', { skip: process.platform !== 'win32' }, (t) => {
  const source = fs.readFileSync(path.join(SCRIPTS, 'antigravity-send.ps1'), 'utf8');
  const start = source.indexOf('function Split-ModelRow'); const end = source.indexOf('function Is-Preset');
  assert.ok(start > 0 && end > start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-row-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'case.ps1');
  fs.writeFileSync(file, `${source.slice(start, end)}\n$levels = @('Low','Medium','High','Extra High')\n`
    + `@(${Object.keys(ROWS).map((name) => `'${name}'`).join(',')}) | ForEach-Object { $r = Split-ModelRow $_ $levels; "$($r.name)|$($r.level)" }\n`);
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual(out.trim().split(/\r?\n/), Object.values(ROWS).map((row) => row.join('|')));
});
