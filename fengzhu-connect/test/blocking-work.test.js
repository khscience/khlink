'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-block-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('one pass over a log opens it once, off the main thread', async (t) => {
  const { holdFile, openHeld, closeHeld } = require('../src/held-files');
  const file = path.join(temp(t), 'log.jsonl');
  fs.writeFileSync(file, 'one\n');
  const release = await holdFile(file);
  const again = await holdFile(file);
  const real = fs.openSync;
  let opens = 0;
  fs.openSync = (...args) => { opens += 1; return real(...args); };
  t.after(() => { fs.openSync = real; });
  const read = () => {
    const fd = openHeld(file);
    try { const b = Buffer.alloc(16); return b.toString('utf8', 0, fs.readSync(fd, b, 0, 16, 0)); } finally { closeHeld(fd); }
  };
  assert.equal(read(), 'one\n');
  fs.appendFileSync(file, 'two\n');
  opens = 0;
  assert.equal(read(), 'one\ntwo\n', 'appended lines are visible');
  release(); release();
  assert.equal(read(), 'one\ntwo\n', 'still held by the other reader');
  assert.equal(opens, 0);
  again();
  assert.equal(read(), 'one\ntwo\n');
  assert.equal(opens, 1, 'opens by itself once nobody holds it');
  (await holdFile(path.join(path.dirname(file), 'missing')))();
});

test('an expired Codex lookup answers at once and refreshes aside', { skip: process.platform !== 'win32' }, (t) => {
  const root = temp(t);
  const make = (name) => {
    const exe = path.join(root, name, 'app', 'resources', 'codex.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, '');
    return exe;
  };
  fs.mkdirSync(path.join(root, 'WindowsApps'));
  const old = make('OpenAI.Codex_1.0.0.0_x64__t'); const next = make('OpenAI.Codex_2.0.0.0_x64__t');
  const probe = `
    const cp = require('node:child_process'); const path = require('node:path');
    const dir = f => path.resolve(f, '../../..');
    let sync = 0; const aside = [];
    cp.execFileSync = () => { sync++; return dir(process.env.OLD); };
    cp.spawnSync = () => { sync++; return { status: 0 }; };
    cp.execFile = (file, args, options, done) => { aside.push([file, done]); };
    const now = Date.now; let shift = 0; Date.now = () => now() + shift;
    const { findCodexBinary } = require(process.env.CLIENT);
    const out = [findCodexBinary() === process.env.OLD, sync];
    shift = 200000;
    out.push(findCodexBinary() === process.env.OLD, findCodexBinary() === process.env.OLD, sync, aside.length);
    for (const [file, done] of aside.splice(0)) done(null, dir(process.env.NEXT));
    out.push(findCodexBinary() === process.env.NEXT);
    shift = 400000; findCodexBinary();
    for (const [file, done] of aside.splice(0)) done(Object.assign(new Error('timed out'), { killed: true }));
    out.push(findCodexBinary() !== 'codex');
    console.log(JSON.stringify(out));`;
  const env = { ...process.env, ProgramFiles: root, LOCALAPPDATA: root, USERPROFILE: root, OLD: old, NEXT: next, CLIENT: require.resolve('../src/codex-client') };
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ['-e', probe], { encoding: 'utf8', env })),
    [true, 2, true, true, 2, 2, true, true]);
});

test('the Antigravity project list reads the search index once, not once per conversation', (t) => {
  const ag = require('../src/backends/antigravity');
  const { DatabaseSync } = ag.loadSqlite();
  const home = temp(t);
  const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  db.exec(`create table conversation_summaries (conversation_id text primary key, last_modified_time text, workspace_uris text, project_id text, parent_conversation_id text);
    create virtual table conversations_fts using fts5(conversation_id unindexed, project, body); begin`);
  const project = '11111111-2222-3333-4444-555555555555';
  const row = db.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?)');
  const index = db.prepare('insert into conversations_fts values (?, ?, ?)');
  for (let i = 0; i < 2000; i++) {
    row.run(`c${i}`, `2026-12-${10 + (i % 15)}`, '["file:///d%3A/work/app"]', project, '');
    index.run(`c${i}`, 'My app', 'words '.repeat(200));
  }
  db.exec('commit'); db.close();
  const started = performance.now();
  const projects = ag.readProjects(home);
  const ms = performance.now() - started;
  assert.deepEqual(projects.map((p) => [p.id, p.name]), [[project, 'My app']]);
  assert.ok(ms < 1000, `${Math.round(ms)} ms`);
});

test('a conversation poll never checks its files synchronously', async (t) => {
  const { AntigravitySyncMethods } = require('../src/backends/antigravity-sync');
  const mixin = AntigravitySyncMethods || require('../src/connector').Connector.prototype;
  const home = temp(t);
  fs.mkdirSync(path.join(home, 'conversations')); fs.mkdirSync(path.join(home, 'annotations'));
  const ids = Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  for (const id of ids) {
    for (const suffix of ['.db', '.db-wal']) fs.writeFileSync(path.join(home, 'conversations', id + suffix), 'x');
    fs.writeFileSync(path.join(home, 'annotations', `${id}.pbtxt`), 'title:"a"');
  }
  const seen = [];
  const self = Object.assign(Object.create(mixin), { config: { accountKey: 'k' }, antigravityHomeDir: home, antigravityThreads: new Map(),
    recoverInterruptedAntigravityAcpTurns() {}, drainAntigravityQueues: async () => {}, emit() {}, saveAntigravityThreads() {}, log(e) { throw e; } });
  const sync = mixin.syncAntigravityConversation;
  self.syncAntigravityConversation = async function (dir, name, id, a, b, c, source) {
    seen.push(id);
    assert.equal(source.stats.get(`${id}.db-wal`).size, 1);
    assert.ok(source.annotations.get(`${id}.pbtxt`));
    return false;
  };
  assert.equal(typeof sync, 'function');
  const real = fs.statSync; const checked = [];
  fs.statSync = (file, ...rest) => { checked.push(String(file)); return real(file, ...rest); };
  try { await self.pollAntigravity(); } finally { fs.statSync = real; }
  assert.equal(seen.length, 30);
  assert.deepEqual(checked.filter((file) => ids.some((id) => file.includes(id))), []);
});

test('stall reports add up the long tail of small reads', () => {
  const probe = `
    const { performance } = require('node:perf_hooks'); let clock = 0; performance.now = () => clock;
    const fs = require('node:fs'); fs.statSync = () => { clock += 20; };
    const { installSyncProbe, takeSyncTally } = require(process.env.PROBE);
    installSyncProbe(); for (let i = 0; i < 1000; i++) fs.statSync('C:/x/' + i);
    console.log(JSON.stringify(takeSyncTally()));`;
  const rows = JSON.parse(execFileSync(process.execPath, ['-e', probe], { encoding: 'utf8', env: { ...process.env, PROBE: require.resolve('../src/sync-probe') } }));
  assert.equal(rows.length, 6);
  assert.equal(rows[5], '995 other files 19.9s (995 calls)');
});
