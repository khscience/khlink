const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Connector } = require('../src/connector');
const { FollowupStore } = require('../src/followup-store');
const { encodeRequestMarker } = require('../src/request-marker');

const thread = '01a19060-ee3e-7530-b147-6023d163dd4e';
const first = '63fb9834-8eb7-409e-afeb-85aff9d7e3ad';
const second = '0b3a8318-44cd-42da-81c0-ef81d757715c';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlCZbQAAAAASUVORK5CYII=';

function imageMessage(marker = '') {
  return { type: 'response_item', payload: { type: 'message', role: 'user', content: [
    { type: 'input_text', text: marker }, { type: 'input_image', image_url: image, detail: 'original' },
  ] } };
}

function completedImage(threadId, clientId, type = 'UserMessage') {
  return { type: 'event_msg', payload: { type: 'item_completed', thread_id: threadId, turn_id: 'turn',
    item: { type, client_id: clientId, id: 'rendered-id', content: [{ type: 'image', image_url: image }] } } };
}

for (const mode of ['normal', 'streaming', 'reconcile']) {
  for (const proof of ['request marker', 'completed client ID']) {
    test(`pure image delivery uses the ${proof} once during ${mode} rollout reading`, async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-pure-image-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const file = path.join(dir, `rollout-${thread}.jsonl`);
      const store = new FollowupStore(path.join(dir, 'followups.dat'));
      const now = Date.now();
      store.items = [first, second].map(requestId => ({
        id: requestId, requestId, threadId: thread, text: '', displayText: '', state: 'desktop_queued',
        createdAt: now - 5000, attachments: [{ name: 'same.png', mimeType: 'image/png' }],
      }));
      const emitted = [];
      const connector = Object.assign(Object.create(Connector.prototype), {
        followups: store, rolloutFilesByThread: new Map([[thread, file]]), rolloutOffsets: new Map(),
        rolloutPartialOffsets: new Map(), hiddenRollouts: new Set(), historyBackfillPromises: new Map(),
        desktopMetadataAt: new Map([[thread, now]]), desktopActiveThreads: new Set(), desktopStatuses: new Map(),
        noteRolloutRead() {}, trackCodexWaiting() { return false; }, historyItemFrame() { return {}; },
        async putHistoryItems() {}, async syncThreadMetadata() {}, publishRolloutStatus() {}, log() {},
        noteMatchedRolloutFollowupStarted() {}, releaseFollowupAttachments() {}, stopping: false,
        emit(kind, id, payload) { if (kind === 'followup.started') emitted.push([id, payload.id]); },
      });
      async function read(records) {
        const offset = fs.existsSync(file) ? fs.statSync(file).size : 0;
        fs.appendFileSync(file, records.map(record => JSON.stringify({ ...record, timestamp: new Date().toISOString() })).join('\n') + '\n');
        if (mode === 'normal') await connector.syncDesktopRollout(thread, file, { startOffset: offset });
        if (mode === 'streaming') await connector.syncDesktopRolloutStreaming(thread, file, { offset, actualSize: fs.statSync(file).size, firstRead: false });
        if (mode === 'reconcile') connector.reconcileStartedFollowups(thread, file);
      }

      await read([imageMessage(), completedImage('different-thread', first), completedImage(thread, first, 'AgentMessage')]);
      assert.deepEqual(store.items.map(item => item.id), [first, second]);
      assert.deepEqual(emitted, []);
      const delivered = proof === 'request marker' ? imageMessage(encodeRequestMarker(first)) : completedImage(thread, first);
      await read([delivered, delivered, completedImage(thread, first)]);
      assert.deepEqual(store.items.map(item => item.id), [second]);
      assert.deepEqual(emitted, [[thread, first]]);
    });
  }
}
