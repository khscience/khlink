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

test('a busy computer never swaps the Store Codex for an old local copy', { skip: process.platform !== 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-busy-'));
  try {
    const make = (...parts) => {
      const file = path.join(root, ...parts, 'codex.exe');
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '');
      return file;
    };
    const store = make('Store', 'OpenAI.Codex_26.1218.6710.0_x64__test', 'app', 'resources');
    const local = make('OpenAI', 'Codex', 'bin', 'f71a721e0e6193a9');
    fs.mkdirSync(path.join(root, 'WindowsApps'));
    const script = `
      const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
      const dir=path.resolve(process.env.STORE,'../../..'); const aside=[]; const out=[];
      cp.execFileSync=(file)=>{ if(/powershell/i.test(file)) throw Object.assign(new Error('slow'),{code:'ETIMEDOUT'});
        return '\\r\\nHKEY_CURRENT_USER\\\\x\\r\\n    PackageRootFolder    REG_SZ    '+dir+'\\r\\n'; };
      cp.spawnSync=()=>({error:{code:'ETIMEDOUT'},status:null});
      cp.execFile=(file,args,options,done)=>{ aside.push([file,done]); };
      const now=Date.now; let shift=0; Date.now=()=>now()+shift;
      const {findCodexBinary}=require(process.env.CLIENT);
      const pick=()=>{ const f=findCodexBinary(); out.push(f===process.env.STORE?'store':f===process.env.LOCAL?'local':f); };
      const answer=(broken)=>{ for(const [file,done] of aside.splice(0)) /powershell/i.test(file)?done(null,''):done(broken?new Error('EBUSY'):null); };
      pick();
      shift+=200000; pick(); answer(true); pick();
      shift+=200000; pick(); answer(false); pick();
      shift+=200000; pick(); answer(true); shift+=10000; pick(); answer(true); pick();
      fs.rmSync(dir,{recursive:true}); pick();
      console.log(JSON.stringify(out));`;
    const result = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env,
      ProgramFiles: root, LOCALAPPDATA: root, USERPROFILE: root, STORE: store, LOCAL: local, CLIENT: require.resolve('../src/codex-client') } }));
    // Slow start, an empty list, one failed check: all keep the Store build.
    // Two failures in a row, or a removed package, do not.
    assert.deepEqual(result, ['store', 'store', 'store', 'store', 'store', 'store', 'store', 'local', 'local']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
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

test('a turn seen to fail is stored as failed though the thread list still says active', async () => {
  const c = Object.assign(Object.create(Connector.prototype), { desktopStatuses: new Map(), desktopQuietStatuses: new Set() });
  const row = { id: 'task', status: { type: 'active' }, updatedAt: 1 };
  assert.equal(c.settledThread(row), row);
  c.desktopStatuses.set('task', 'mobile_running');
  assert.equal(c.settledThread(row), row);
  c.desktopStatuses.set('task', 'failed');
  assert.equal(c.settledThread(row).status, 'failed');
  // A completion only inferred from silence is not an end.
  c.desktopStatuses.set('task', 'completed'); c.desktopQuietStatuses.add('task');
  assert.equal(c.settledThread(row), row);
});

test('the poll uploads the row again once an active thread is seen to fail', async () => {
  const puts = [];
  const c = Object.assign(Object.create(Connector.prototype), {
    codex: { ready: true, request: async (_, p) => ({ data: p.archived ? [] : [{ id: 'task', status: { type: 'active' }, updatedAt: 1 }] }) },
    realtimeThreads: new Map(), desktopStatuses: new Map([['task', 'mobile_running']]), desktopStatusAt: new Map(), desktopQuietStatuses: new Set(),
    isConnected: () => true, log: () => {}, emit: () => {}, reconcileDesktopThreadStatus: () => {},
    syncNativeDesktopQueues: async () => {}, syncPinnedMetadata: async () => {},
    syncThreadMetadata: async (row) => { puts.push(c.settledThread(row).status); },
  });
  await c.syncDesktopActivity();
  c.desktopStatuses.set('task', 'failed');
  await c.syncDesktopActivity();
  await c.syncDesktopActivity();
  assert.deepEqual(puts, [{ type: 'active' }, 'failed']);
});
