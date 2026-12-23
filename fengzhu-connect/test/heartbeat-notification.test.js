const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Connector, readRolloutEvidence } = require('../src/connector');
const { WorkbenchApi } = require('../src/workbench-api');

const scheduled = 'automation_heartbeat_scheduled';
const id = 'same-thread';
const start = (turn_id, turn_trigger = scheduled) => ({
  type: 'task_started', turn_id, turn_attribution: { turn_id, turn_trigger },
});
const end = (turn_id, decision = 'DONT_NOTIFY') => ({
  type: 'task_complete', turn_id,
  last_agent_message: '<heartbeat>\n  <automation_id>job</automation_id>\n  <decision>' +
    decision + '</decision>\n  <message>Report</message>\n</heartbeat>',
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-heartbeat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rollout.jsonl');
  let at = Date.now() - 10000;
  const append = (...records) => {
    for (const payload of records) fs.appendFileSync(file, JSON.stringify({
      type: 'event_msg', timestamp: new Date(at += 100).toISOString(), payload,
    }) + '\n');
    return readRolloutEvidence(file);
  };
  const events = [];
  const c = Object.assign(Object.create(Connector.prototype), {
    desktopStatuses: new Map(), threadState: new Map(), config: {},
    rolloutFilesByThread: new Map([[id, file]]),
    log() {}, isBridgeOwnedThread: () => false, connectorRunsThread: () => false,
    mutedThreads: { mutedIds: () => ['other'] }, canShutdownSafely: () => true,
    withThreadTurnLock: async () => {}, pushCodexUsage: async () => {},
    codexProfileIsolationReady: () => false, _statusWriter: { write: JSON.parse },
    emit(kind, threadId, value) {
      if (kind === 'thread.status' || kind === 'codex.event') events.push(value);
      ui.onConnectorEmit(kind, threadId, value);
    },
  });
  const ui = new WorkbenchApi(c);
  const relays = [];
  ui.maybeTriggerAutoRelay = async threadId => { relays.push(threadId); };
  const publish = (e, force = false) => c.publishRolloutStatus(id, c.turnStatus(id, e.status), file, e, force);
  return { c, ui, events, relays, append, publish };
}

test('silent scheduled end clears phone and desktop without firing tray, completion or relay', t => {
  const { c, ui, events, relays, append, publish } = fixture(t);
  publish(append(start('a')));
  assert.equal(c.writeStatus(true).activeThreads[0].status, 'desktop_running');
  ui.streams.set(id, { text: 'work' });
  const e = append(end('a'));
  c.reconcileDesktopThreadStatus({ id, status: 'notLoaded' }, false);
  assert.equal(events.at(-1).quiet, true);
  assert.equal(events.at(-1).status, 'unknown');
  assert.equal(events.at(-1).turnId, 'a');
  assert.equal(c.desktopStatuses.get(id), 'completed');
  assert.equal(ui.liveStatuses.get(id).status, 'unknown');
  assert.equal(ui.streams.has(id), false);
  assert.deepEqual(relays, []);
  assert.deepEqual(c.writeStatus(true).activeThreads, []);
  assert.deepEqual(c.writeStatus(true).mutedThreads, ['other', id]);
  assert.deepEqual(c.mutedThreads.mutedIds(), ['other']);
  publish(e);
  c.publishThreadStatus(id, 'completed');
  assert.equal(events.length, 2);
  publish(e, true);
  assert.equal(events.at(-1).quiet, true);
  publish(append(start('b', 'composer')));
  assert.deepEqual(c.writeStatus(true).mutedThreads, ['other']);
  publish(e); // older file read must not silence or finish b
  assert.equal(events.at(-1).status, 'desktop_running');
  publish(append(end('b')));
  assert.equal(events.at(-1).status, 'completed');
  assert.equal(events.at(-1).quiet, undefined);
  assert.deepEqual(relays, [id]);
  publish(e); // an old silent page cannot overwrite the newer, visible completion
  assert.equal(ui.liveStatuses.get(id).status, 'completed');
  assert.deepEqual(c.writeStatus(true).mutedThreads, ['other']);
});

test('Codex environment-only user envelope preserves attribution, real input wins', t => {
  const { c, append } = fixture(t);
  const file = c.rolloutFilesByThread.get(id);
  const text = '<environment_context>\n<current_date>today</current_date>\n</environment_context>';
  for (const [turn, extra] of [['a', ''], ['b', '\nactual prompt']]) {
    append(start(turn));
    fs.appendFileSync(file, JSON.stringify({ type: 'response_item', payload: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: text + extra }],
    } }) + '\n');
    assert.equal(Boolean(append(end(turn)).silentHeartbeat), !extra);
  }
});

test('back-to-back scheduled turns including NOTIFY retain separate decisions even between polls', t => {
  const { c, append, events, publish } = fixture(t);
  for (const [turn, decision] of [['a', 'DONT_NOTIFY'], ['b', 'DONT_NOTIFY'], ['c', 'NOTIFY']]) {
    const e = append(start(turn), end(turn, decision));
    publish(e);
    publish(e);
  }
  assert.deepEqual(events.map(e => [e.turnId, e.status]), [
    ['a', 'unknown'], ['b', 'unknown'], ['c', 'completed'],
  ]);
  assert.deepEqual(c.writeStatus(true).mutedThreads, ['other']);
});

test('metadata cannot preempt the decision and both protocol/file orders stay silent', t => {
  const { c, append, publish, events } = fixture(t);
  for (const turn of ['protocol-first', 'file-first']) {
    publish(append(start(turn)));
    c.reconcileDesktopThreadStatus({ id, status: 'completed' }, false);
    assert.equal(events.at(-1).status, 'desktop_running');
    const evidence = append(end(turn));
    if (turn === 'file-first') publish(evidence);
    c.onCodexNotification({ method: 'turn/completed', params: { threadId: id, turn: { id: turn, status: 'completed' } } });
    if (turn === 'protocol-first') publish(evidence);
    assert.equal(events.at(-1).quiet, true);
  }
  assert.ok(events.every(e => e.status === 'desktop_running' || (e.quiet && e.status === 'unknown')));
});

test('fail open on manual text, missing or mismatched starts, errors and ambiguous decisions', t => {
  const { append } = fixture(t);
  for (const rows of [
    [end('missing')],
    [start('a'), end('other')],
    [start('b', 'composer'), end('b')],
    [start('c'), { type: 'user_message', message: 'manual' }, end('c')],
    [start('d'), end('d', 'NOTIFY')],
    [start('e'), end('e', 'DONT_NOTIFY</decision><decision>NOTIFY')],
    [start('f'), { ...end('f'), last_agent_message: 'example ' + end('f').last_agent_message }],
    [start('g'), { ...end('g'), type: 'turn_aborted' }],
    [start('h'), { ...end('h'), type: 'error' }],
  ]) assert.notEqual(append(...rows).silentHeartbeat, true);
});
