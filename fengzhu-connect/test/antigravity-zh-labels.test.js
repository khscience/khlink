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
