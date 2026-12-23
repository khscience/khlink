'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Connector } = require('../src/connector');
const {
  parseTomlStringValue,
  readCodexSqliteHome,
  resolveCodexStateFile,
} = require('../src/codex-state');

function withCodexEnv(t, overrides) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createStateDb(file, { withName = true, rows = [] } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync } = require('../src/backends/antigravity').loadSqlite();
  const db = new DatabaseSync(file);
  try {
    if (withName) {
      db.exec('create table threads (id text, name text, title text, preview text, first_user_message text, cwd text, rollout_path text, updated_at_ms integer, updated_at integer, created_at_ms integer, created_at integer, archived integer, originator text)');
      const ins = db.prepare('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const r of rows) {
        ins.run(r.id, r.name ?? null, r.title ?? '', r.preview ?? '', r.first_user_message ?? '', r.cwd ?? '', r.rollout_path ?? '', r.updated_at_ms ?? 0, r.updated_at ?? 0, r.created_at_ms ?? 0, r.created_at ?? 0, r.archived ?? 0, r.originator ?? 'codex_cli_rs');
      }
    } else {
      db.exec('create table threads (id text, title text, rollout_path text, updated_at integer, archived integer, originator text)');
      const ins = db.prepare('insert into threads values (?, ?, ?, ?, ?, ?)');
      for (const r of rows) {
        ins.run(r.id, r.title ?? '', r.rollout_path ?? '', r.updated_at ?? 0, r.archived ?? 0, r.originator ?? 'codex_cli_rs');
      }
    }
  } finally {
    db.close();
  }
}

test('parseTomlStringValue parses single-quoted Windows paths, double-quoted escapes and comments', () => {
  assert.equal(parseTomlStringValue("'G:\\CodexData\\.codex'"), 'G:\\CodexData\\.codex');
  assert.equal(parseTomlStringValue("'G:\\CodexData\\.codex' # migrated"), 'G:\\CodexData\\.codex');
  assert.equal(parseTomlStringValue('"G:\\\\CodexData\\\\.codex" # comment'), 'G:\\CodexData\\.codex');
  assert.equal(parseTomlStringValue('"path with \\"quotes\\""'), 'path with "quotes"');
  assert.equal(parseTomlStringValue("'unclosed"), null);
  assert.equal(parseTomlStringValue("'a' trailing"), null);
  assert.equal(parseTomlStringValue('bare_value'), null);
});

test('readCodexSqliteHome honors CODEX_SQLITE_HOME, top-level config.toml, BOM, and ignores section keys', (t) => {
  const home = makeTempDir(t, 'khlink-codex-home-');
  const migrated = makeTempDir(t, 'khlink-codex-sqlite-');
  fs.writeFileSync(path.join(home, 'config.toml'), [
    '\uFEFF# sqlite_home = \'X:\\Commented\'',
    `sqlite_home = '${migrated}'`,
    '',
    '[profiles.other]',
    "sqlite_home = 'Z:\\WrongSection'",
  ].join('\n'));

  assert.equal(readCodexSqliteHome(home, { CODEX_HOME: home }), migrated);

  const envOverride = path.join(migrated, 'env-dir');
  assert.equal(readCodexSqliteHome(home, { CODEX_HOME: home, CODEX_SQLITE_HOME: envOverride }), envOverride);

  // An explicit custom codexHome different from CODEX_HOME ignores global CODEX_SQLITE_HOME.
  const otherHome = makeTempDir(t, 'khlink-other-home-');
  assert.equal(readCodexSqliteHome(otherHome, { CODEX_HOME: home, CODEX_SQLITE_HOME: envOverride }), null);

  // Relative sqlite_home resolves against codexHome; section-only sqlite_home is ignored.
  fs.writeFileSync(path.join(otherHome, 'config.toml'), "sqlite_home = 'db-dir'\n");
  assert.equal(readCodexSqliteHome(otherHome, { CODEX_HOME: otherHome }), path.resolve(otherHome, 'db-dir'));

  fs.writeFileSync(path.join(otherHome, 'config.toml'), '[profiles.dev]\nsqlite_home = \'Z:\\SectionOnly\'\n');
  assert.equal(readCodexSqliteHome(otherHome, { CODEX_HOME: otherHome }), null);
});

test('resolveCodexStateFile prefers sqlite_home, supports legacy sqlite/ subdir and picks highest state_<N>.sqlite', (t) => {
  const home = makeTempDir(t, 'khlink-state-home-');
  const sqliteHome = makeTempDir(t, 'khlink-state-target-');

  // Legacy sqlite/ subdir fallback when root has no state DB.
  const legacyDb = path.join(home, 'sqlite', 'state_5.sqlite');
  createStateDb(legacyDb);
  assert.equal(resolveCodexStateFile(home, { CODEX_HOME: home }), legacyDb);

  // Root state_5.sqlite wins over legacy sqlite/ subdir.
  const rootDb = path.join(home, 'state_5.sqlite');
  createStateDb(rootDb);
  assert.equal(resolveCodexStateFile(home, { CODEX_HOME: home }), rootDb);

  // Configured sqlite_home wins over stale rootDb and legacyDb.
  fs.writeFileSync(path.join(home, 'config.toml'), `sqlite_home = '${sqliteHome}'\n`);
  const migratedDb = path.join(sqliteHome, 'state_5.sqlite');
  createStateDb(migratedDb);
  assert.equal(resolveCodexStateFile(home, { CODEX_HOME: home }), migratedDb);

  // Future schema bump (state_6.sqlite) takes precedence over state_5.sqlite in the same directory.
  const futureDb = path.join(sqliteHome, 'state_6.sqlite');
  createStateDb(futureDb);
  assert.equal(resolveCodexStateFile(home, { CODEX_HOME: home }), futureDb);
});

test('codexQuestionThreadInfo, codexTitleShared, codexStatusMetadata, and indexed rollouts work with sqlite_home', async (t) => {
  const home = makeTempDir(t, 'khlink-migrated-home-');
  const sqliteHome = makeTempDir(t, 'khlink-migrated-data-');
  withCodexEnv(t, { CODEX_HOME: home, CODEX_SQLITE_HOME: undefined });

  const sessionsDir = path.join(home, 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  const id = '01a1e4b9-fb39-7b23-9c55-c88d6fb39bba';
  const otherId = '01a1e4b9-fb39-7b23-9c55-c88d6fb39bbb';
  const rollout = path.join(sessionsDir, `rollout-2026-12-21T01-00-00-${id}.jsonl`);
  const now = Date.now();
  fs.writeFileSync(rollout, `${JSON.stringify({ timestamp: new Date(now - 5_000).toISOString(), type: 'event_msg', payload: { type: 'task_started' } })}\n`);

  // Put an obsolete DB without `name` column in <home>/sqlite/state_5.sqlite (exact real-world layout)
  // while config.toml points sqlite_home to sqliteHome containing the live state_5.sqlite.
  createStateDb(path.join(home, 'sqlite', 'state_5.sqlite'), { withName: false, rows: [] });
  fs.writeFileSync(path.join(home, 'config.toml'), `sqlite_home = '${sqliteHome}'\n`);
  createStateDb(path.join(sqliteHome, 'state_5.sqlite'), {
    withName: true,
    rows: [
      { id, name: '12 KH Link（续）', title: 'first prompt', rollout_path: rollout, updated_at_ms: now, archived: 0, originator: 'codex_cli_rs' },
      { id: otherId, name: '同名测试', title: 'dup', rollout_path: 'dup.jsonl', updated_at_ms: now - 1000, archived: 0 },
      { id: '01a1e4b9-fb39-7b23-9c55-c88d6fb39bbc', name: '同名测试', title: 'dup2', rollout_path: 'dup2.jsonl', updated_at_ms: now - 2000, archived: 0 },
    ],
  });

  const connector = Object.create(Connector.prototype);
  connector.codexStateFile = path.join(home, 'state_5.sqlite'); // simulate stale nonexistent default
  connector.rolloutFilesByThread = new Map();
  connector.hiddenRollouts = new Set();
  connector.reconcileStartedFollowups = () => {};
  const published = [];
  connector.publishRolloutStatus = (threadId, status) => published.push([threadId, status]);
  connector.syncDesktopRollout = async () => {};

  assert.deepEqual(connector.codexQuestionThreadInfo(id), {
    title: '12 KH Link（续）',
    file: rollout,
    archivedNamesake: false,
  });
  assert.equal(connector.codexQuestionThreadInfo(otherId), null);
  assert.equal(connector.codexTitleShared(id, '12 KH Link（续）'), false);
  assert.equal(connector.codexTitleShared(otherId, '同名测试'), true);
  assert.deepEqual(connector.codexStatusMetadata(id), {
    path: rollout,
    updatedAt: now,
    originator: 'codex_cli_rs',
  });

  await connector.bootstrapRecentRolloutStatuses(sessionsDir);
  assert.deepEqual(published, [[id, 'desktop_running']]);
});

test('codexQuestionThreadInfo handles legacy schema without name column and falls back to mapped rollout when moved', (t) => {
  const home = makeTempDir(t, 'khlink-legacy-schema-');
  withCodexEnv(t, { CODEX_HOME: home, CODEX_SQLITE_HOME: undefined });

  const realRollout = path.join(home, 'rollout-real.jsonl');
  fs.writeFileSync(realRollout, '');
  const id = '01a1e4b9-fb39-7b23-9c55-c88d6fb39bbd';
  createStateDb(path.join(home, 'sqlite', 'state_5.sqlite'), {
    withName: false,
    rows: [
      { id, title: '旧库标题', rollout_path: path.join(home, 'missing-old.jsonl'), updated_at: 1700000000, archived: 0 },
    ],
  });

  const connector = Object.create(Connector.prototype);
  connector.rolloutFilesByThread = new Map([[id, realRollout]]);
  connector.log = () => {};

  assert.deepEqual(connector.codexQuestionThreadInfo(id), {
    title: '旧库标题',
    file: realRollout,
    archivedNamesake: false,
  });
  assert.equal(connector.codexTitleShared(id, '旧库标题'), false);
});

test('sendBackgroundQuestion locates rollout via localCodexThread when state_5.sqlite lives in CODEX_SQLITE_HOME', async (t) => {
  const home = makeTempDir(t, 'khlink-bg-q-home-');
  const sqliteHome = makeTempDir(t, 'khlink-bg-q-sqlite-');
  withCodexEnv(t, { CODEX_HOME: home, CODEX_SQLITE_HOME: sqliteHome });

  const id = '01a1e4b9-fb39-7b23-9c55-c88d6fb39bbe';
  const rollout = path.join(home, `rollout-2026-12-21T02-00-00-${id}.jsonl`);
  const now = new Date().toISOString();
  fs.writeFileSync(rollout, [
    JSON.stringify({ timestamp: now, type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-bg-1' } }),
    JSON.stringify({
      timestamp: now,
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'request_user_input_async',
        call_id: 'call-bg-1',
        arguments: JSON.stringify({ questions: [{ title: '继续吗？', options: ['继续', '停止'] }] }),
      },
    }),
  ].join('\n') + '\n');

  createStateDb(path.join(sqliteHome, 'state_5.sqlite'), {
    withName: true,
    rows: [{ id, name: '后台提问测试', rollout_path: rollout, updated_at_ms: Date.now(), archived: 0 }],
  });

  const qId = JSON.stringify(['request_user_input_async', 'call-bg-1', 0]);
  const replyText = `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: qId, question: '继续吗？', answer: '继续' }])}\n</send_user_message_question_reply>`;

  const connector = Object.create(Connector.prototype);
  connector.rolloutFilesByThread = new Map(); // deliberately empty so localCodexThread(id) is used
  connector.config = {};
  const receiptRows = new Map();
  connector.codexQuestionReceipts = {
    get: (k) => receiptRows.get(k),
    begin: (k, _kind, meta) => { const row = { id: k, state: 'dispatching', ...meta }; receiptRows.set(k, row); return row; },
    update: (k, v) => { Object.assign(receiptRows.get(k), v); return receiptRows.get(k); },
  };
  const executed = [];
  connector.executeCommand = async (req, opts) => {
    opts.beforeWrite();
    executed.push(req);
    return { accepted: true };
  };

  let beforeWriteOffset = null;
  const result = await connector.sendBackgroundQuestion(
    { threadId: id, requestId: 'req-bg-1', displayText: replyText, text: replyText, attachments: [] },
    (offset) => { beforeWriteOffset = offset; },
  );

  assert.equal(result.steered, true);
  assert.equal(Number.isSafeInteger(beforeWriteOffset), true);
  assert.equal(executed.length, 1);
  assert.equal(executed[0].action, 'turn.steer');
  assert.equal(executed[0].args.turnId, 'turn-bg-1');
});

