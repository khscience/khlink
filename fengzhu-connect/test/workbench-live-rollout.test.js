const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Connector } = require('../src/connector');
const { WorkbenchApi } = require('../src/workbench-api');

test('a missed watcher append reaches the workbench from the latest tail before catch-up fills the gap', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-workbench-live-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = '01a19060-ee3e-7530-b147-6023d163dd4e';
  const file = path.join(root, 'rollout-2026-11-22T13-13-54-' + id + '.jsonl');
  const time = Date.now(), line = (ms, payload, type = 'event_msg') => JSON.stringify({
    timestamp: new Date(time + ms).toISOString(), type, payload,
  }) + '\n';
  const old = line(-5, { type: 'task_complete', turn_id: 'previous' });
  fs.writeFileSync(file, old + line(-4, { type: 'user_message', message: '较早的消息' })
    + line(-3, { padding: '1'.repeat(1200 * 1024) }, 'other')
    + line(-2, { type: 'task_started', turn_id: 'current' })
    + line(-1, { type: 'user_message', message: '现在的进展怎么样？' }));
  const published = [], states = [];
  const connector = Object.assign(Object.create(Connector.prototype), {
    rolloutFilesByThread: new Map([[id, file]]), rolloutOffsets: new Map([[file, Buffer.byteLength(old)]]),
    historyBackfillPromises: new Map(), desktopStatuses: new Map(), desktopMetadataAt: new Map([[id, time]]),
    desktopActiveThreads: new Set(), followups: { matchStarted: () => null },
    historyItemFrame: async (_tid, _id, value) => ({ text: value.text }), putHistoryItems: async (_tid, rows) => published.push(rows),
    trackCodexWaiting: () => false, noteRolloutRead: () => {}, syncThreadMetadata: async () => {}, emit: () => {},
    turnStatus: (_tid, status) => status, publishRolloutStatus: (_tid, status) => states.push(status),
  });
  await connector.syncWorkbenchCodexThread(id);
  assert.deepEqual(published[0].map(r => r.text), ['现在的进展怎么样？']);
  assert.ok(published.flat().some(r => r.text === '较早的消息'));
  const current = published.flat().filter(r => r.text === '现在的进展怎么样？');
  assert.equal(new Set(current.map(row => row.id)).size, 1);
  assert.equal(states.at(-1), 'running');
  assert.equal(connector.rolloutOffsets.get(file), fs.statSync(file).size);
  const count = published.length;
  await connector.syncWorkbenchCodexThread(id);
  assert.equal(published.length, count);
});

test('latest single and group reads repair Codex, older pages and unrelated agents do no sync', async () => {
  const calls = [];
  const api = new WorkbenchApi({
    config: {}, threadBackendId: id => id === 'a' ? 'codex' : 'claude',
    syncWorkbenchCodexThread: async id => calls.push(id),
  });
  api.readLocalItems = async () => ({ items: [], nextSteps: [] });
  api.readLocalThreads = async () => [];
  const group = { id: 'g', members: [{ threadId: 'a' }, { threadId: 'b' }] };
  api.groups = [group];
  const route = path => api.routeRequest('GET', new URL(path, 'http://localhost'), async () => ({}));
  await route('/workbench/threads/a/items?limit=40');
  await route('/workbench/threads/a/items?limit=40&before=10');
  await route('/workbench/threads/b/items?limit=40');
  await api.groupTimeline('g');
  await api.groupTimeline('g', { beforeByThread: { a: 10 } });
  assert.deepEqual(calls, ['a', 'a']);
});
