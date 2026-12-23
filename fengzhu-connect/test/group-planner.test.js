'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateGroupPlan } = require('../src/group-planner');

function fakeCodex(t, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'KH Link planner CLI '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const trace = path.join(dir, 'trace');
  const program = path.join(dir, 'runner.cjs');
  fs.writeFileSync(program, `
    const fs = require('node:fs'), args = process.argv.slice(2);
    const off = args.includes('mcp_servers.probe.enabled=false');
    fs.appendFileSync(${JSON.stringify(trace)}, [args[0], String(off)].join(' ')+'\\n');
    if (args[0] === 'mcp') {
      console.log('Name   Command  Args  Env  Cwd  Status   Auth');
      console.log('probe  dummy    -     -    -    '+(off && ${JSON.stringify(mode)} !== 'stuck' ? 'disabled' : 'enabled')+'  Unsupported');
    } else {
      process.stdin.resume();
      if (${JSON.stringify(mode)} === 'timeout') setInterval(() => {}, 1000);
      else process.stdin.on('end', () => fs.writeFileSync('answer.json',JSON.stringify({name:'试验'})));
    }
  `);
  const win = process.platform === 'win32';
  const bin = path.join(dir, win ? 'my codex.cmd' : 'my codex');
  fs.writeFileSync(bin, win
    ? '@echo off\r\n"' + process.execPath + '" "' + program + '" %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "' + program + '" "$@"\n', { mode: 0o700 });
  return { bin, trace: () => fs.readFileSync(trace, 'utf8').trim().split('\n') };
}

test('planner uses spaced executable paths and verifies named MCP overrides before execution', async t => {
  const cli = fakeCodex(t, 'ok');
  const result = await generateGroupPlan({ codexBin: cli.bin, requirement: '集合与清点 & %', agents: ['codex'] });
  assert.equal(result.name, '试验');
  assert.deepEqual(cli.trace(), ['mcp false','mcp true','exec true']);
});

test('planner refuses to run the model when a configured MCP remains enabled', async t => {
  const cli = fakeCodex(t, 'stuck');
  await assert.rejects(generateGroupPlan({ codexBin: cli.bin, requirement: '测试', agents: ['codex'] }), /仍启用了 MCP/);
  assert.deepEqual(cli.trace(), ['mcp false','mcp true']);
});

test('a timed-out planner terminates its worker', async t => {
  const cli = fakeCodex(t, 'timeout');
  const actualTimer = global.setTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => actualTimer(fn, ms > 10000 ? 600 : ms, ...args));
  await assert.rejects(generateGroupPlan({ codexBin: cli.bin, requirement: '测试', agents: ['codex'] }), /超时/);
  assert.deepEqual(cli.trace(), ['mcp false','mcp true','exec true']);
});

