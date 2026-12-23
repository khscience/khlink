const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

test('Store discovery compares numeric versions across channels and skips blocked executables', { skip: process.platform !== 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-version-'));
  try {
    const make = dir => {
      const file = path.join(root, 'WindowsApps', dir, 'app', 'resources', 'codex.exe');
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '');
      return file;
    };
    const beta = make('OpenAI.CodexBeta_26.727.4816.0_x64__test');
    const stable = make('OpenAI.Codex_26.1215.5372.0_x64__test');
    const blocked = make('OpenAI.Codex_26.1216.0.0_x64__test');
    for (const scan of [true, false]) {
      const script = [
        "const cp=require('node:child_process'),fs=require('node:fs');",
        "process.env.ProgramFiles=process.env.TEST_ROOT;process.env.LOCALAPPDATA=process.env.TEST_ROOT;let probes=0;cp.execFileSync=()=>process.env.PACKAGES;",
        "cp.spawnSync=(file)=>{probes++; return file===process.env.BLOCKED ? {error:{code:'EPERM'}} : {status:0}};",
        "if(process.env.SCAN==='false') fs.readdirSync=()=>{throw new Error('cannot enumerate')};",
        "const {findCodexBinary}=require(process.env.CLIENT);",
        "console.log(JSON.stringify([findCodexBinary(),findCodexBinary(),findCodexBinary(process.env.PIN),probes]));",
      ].join('\n');
      const pkgs = [beta,stable,blocked].map(p=>path.resolve(p,'../../..')).join('\r\n');
      const result = execFileSync(process.execPath, ['-e',script],{encoding:'utf8',env:{...process.env,
        TEST_ROOT:root,PACKAGES:scan?'':pkgs,BLOCKED:blocked,PIN:beta,
        SCAN:String(scan),CLIENT:require.resolve('../src/codex-client')}});
      assert.deepEqual(JSON.parse(result), [stable,stable,beta,2]);
    }
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

const { Connector } = require('../src/connector');

test('poll coalesces idle rows, retries failed PUTs and notices archive / restore', async () => {
  const events = []; const puts = []; const queries = [];
  const rows = [{id:'first'}, {id:'second'}, {id:'third'}];
  let failed = true; let archived = [];
  const c = Object.assign(Object.create(Connector.prototype), {
    codex: {ready:true, request: async (_, p) => { queries.push(p); return {data:p.archived ? archived : rows}; }},
    realtimeThreads:new Map(), isConnected:()=>true, log:()=>{},
    syncNativeDesktopQueues: async()=>{}, syncPinnedMetadata:async()=>{},
    emit: kind=>{ if(kind==='threads.updated') events.push(kind); },
    syncThreadMetadata: async (row, hidden, changed)=>{
      puts.push([row.id, hidden, changed]);
      if (failed && row.id==='second') { failed=false; throw new Error('temporary'); }
    }
  });
  await c.syncDesktopActivity();
  await c.syncDesktopActivity();
  await c.syncDesktopActivity();
  assert.deepEqual(puts.map(x=>x[0]), ['first','second','third','second']);
  assert.equal(events.length,2);
  rows[1].title='renamed';
  await c.syncDesktopActivity();
  archived=[rows.pop()]; c.archivedSyncAt=0;
  await c.syncDesktopActivity();
  rows.push(archived.pop());
  await c.syncDesktopActivity();
  assert.deepEqual(puts.slice(4), [['second',false,true],['third',true,true],['third',false,true]]);
  assert.equal(events.length,5);
  assert.ok(queries.some(p=>p.archived));
  assert.ok(queries.every(p=>p.sortKey === 'updated_at'));
});

test('a disconnected host recovers without a phone command and respects backoff', async () => {
  let attempts=0;
  const c = Object.assign(Object.create(Connector.prototype), {
    codexRecoveryAttempts:0, writeStatus:()=>{}, isConnected:()=>false,
    codex:{ ready:false, restart:async()=>{ if (++attempts===1) throw new Error('busy'); c.codex.ready=true; } }
  });
  await assert.rejects(c.recoverCodex(),/busy/);
  await c.pollRealtimeSync();
  assert.equal(attempts,1);
  c.codexRetryAt=1;
  await Promise.all([c.pollRealtimeSync(),c.pollRealtimeSync()]);
  assert.equal(attempts,2);
  assert.equal(c.codexRetryAt,0);
});
