const test = require('node:test');
const assert = require('node:assert/strict');
const { Connector, presenceSignature, PRESENCE_FULL_MS } = require('../src/connector');

function connectorWith(state) {
  const connector = Object.create(Connector.prototype);
  const sent = [];
  connector.presencePayload = (sentAt) => ({ deviceName: 'PC', connectorId: 'pc-1', sentAt, pcLoad: { cpu: state.cpu, at: sentAt },
    agents: { claude: true }, activeThreads: state.active, threadOwners: state.owners, ...(state.screen ? { screen: state.screen } : {}) });
  connector.emit = (kind, _threadId, payload) => sent.push([kind, payload]);
  return { connector, sent };
}

test('the whole presence goes out once, then only small beats until something changes', () => {
  const state = { cpu: 10, active: [{ threadId: 't1', status: 'desktop_running', updatedAt: 1 }], owners: [{ threadId: 't1', owner: 'desktop' }] };
  const { connector, sent } = connectorWith(state);
  assert.equal(connector.publishPresence({ sentAt: 1000 }), true);
  assert.ok(sent[0][1].threadOwners);
  // The load and a running turn's event time move every second: still a beat.
  state.cpu = 55; state.active = [{ threadId: 't1', status: 'desktop_running', updatedAt: 2 }];
  // The seconds in between say nothing: each frame wakes every phone.
  for (const at of [2000, 3000, 4000, 5000]) assert.equal(connector.publishPresence({ sentAt: at }), false);
  assert.equal(sent.length, 1);
  assert.equal(connector.publishPresence({ sentAt: 5900 }), false);
  assert.deepEqual(sent[1], ['connector.presence', { deviceName: 'PC', connectorId: 'pc-1', sentAt: 5900, pcLoad: { cpu: 55, at: 5900 } }]);
  assert.ok(JSON.stringify(sent[1][1]).length < 200);
  // A turn finishing changes what the phone must know.
  state.active = [];
  assert.equal(connector.publishPresence({ sentAt: 6900 }), true, 'a change does not wait for the beat');
  assert.deepEqual(sent[2][1].activeThreads, []);
});

test('a phone asking for capabilities and the periodic refresh get the whole presence', () => {
  const state = { cpu: 1, active: [], owners: [] };
  const { connector } = connectorWith(state);
  connector.publishPresence({ sentAt: 1000 });
  assert.equal(connector.publishPresence({ sentAt: 2000 }), false);
  connector.presenceFullDue = true;
  assert.equal(connector.publishPresence({ sentAt: 3000 }), true);
  assert.equal(connector.publishPresence({ sentAt: 4000 }), false);
  assert.equal(connector.publishPresence({ sentAt: 3000 + PRESENCE_FULL_MS }), true);
  assert.equal(connector.publishPresence({ sentAt: 5000 + PRESENCE_FULL_MS, full: true }), true);
});

test('the signature ignores time, load and observation times but not statuses', () => {
  const base = { deviceName: 'PC', sentAt: 1, pcLoad: { cpu: 1 }, activeThreads: [{ threadId: 'a', status: 'desktop_running', updatedAt: 1 }] };
  assert.equal(presenceSignature(base), presenceSignature({ ...base, sentAt: 9, pcLoad: { cpu: 80 }, activeThreads: [{ threadId: 'a', status: 'desktop_running', updatedAt: 9 }] }));
  assert.notEqual(presenceSignature(base), presenceSignature({ ...base, activeThreads: [{ threadId: 'a', status: 'desktop_waiting', updatedAt: 1 }] }));
});

test('a lock or wake setting change immediately sends a full presence', () => {
  const state = { cpu: 1, active: [], owners: [], screen: { supported: true, locked: false, keepAwake: false, wakeActive: false, lockId: null } };
  const { connector, sent } = connectorWith(state);
  assert.equal(connector.publishPresence({ sentAt: 1000 }), true);
  assert.equal(connector.publishPresence({ sentAt: 6000 }), false);
  state.screen = { ...state.screen, locked: true, lockId: 'lock-a' };
  assert.equal(connector.publishPresence({ sentAt: 7000 }), true);
  assert.deepEqual(sent[2][1].screen, state.screen);
  state.screen = { ...state.screen, keepAwake: true, wakeActive: true };
  assert.equal(connector.publishPresence({ sentAt: 8000 }), true);
});

for (const mode of ['relay', 'direct', 'both']) {
  test(mode + ' mode recovers a dropped lock or unlock in two slim beats without forcing extra full frames', async () => {
    const state = { cpu: 1, active: [], owners: [], screen: { supported: true, locked: true, lockId: 'one' } };
    const { connector, sent } = connectorWith(state);
    let publish = sentAt => connector.publishPresence({ sentAt });
    if (mode !== 'relay') {
      const { DirectHub } = require('../src/direct-hub');
      const { decryptJson, ready } = require('../src/crypto');
      await ready();
      const key = require('node:crypto').randomBytes(32).toString('base64');
      const hub = Object.create(DirectHub.prototype);
      connector.config = { deviceId: 'pc-1' };
      hub.connector = connector;
      hub.session = {
        authenticated: true, deviceId: 'phone', key, sequence: 0, channel: { readyState: 'open' },
        framed: { send(raw) {
          const frame = JSON.parse(raw);
          sent.push([frame.kind, decryptJson(key, frame)]);
          return true;
        } },
      };
      if (mode === 'direct') {
        publish = sentAt => hub.sendPresence({ sentAt });
      } else {
        // With both connections up, the relay and the direct hub each tick.
        connector.direct = hub;
        connector.ws = { readyState: 1 };
        const relayed = [];
        connector.sendRelay = (_ws, kind, _threadId, value) => relayed.push([kind, value]);
        delete connector.emit;
        publish = sentAt => {
          const full = connector.publishPresence({ sentAt });
          hub.sendPresence({ sentAt: sentAt + 50 });
          assert.equal(sent.length, relayed.length, 'no duplicate direct frames');
          if (sent.length) {
            const [, value] = relayed.shift();
            assert.deepEqual(sent[0][1].screen, value.screen);
          }
          return full;
        };
      }
    }

    for (const start of [10_000, 26_000]) {
      assert.equal(publish(start), true);
      assert.ok(sent.shift()[1].agents); // simulate losing this frame
      assert.equal(publish(start + 1_000), false);
      assert.equal(sent.length, 0);
      for (const delta of [5_000, 10_000, 15_000]) {
        assert.equal(publish(start + delta), false);
        assert.equal(sent.length, 1);
        const [kind, beat] = sent.shift();
        assert.equal(kind, 'connector.presence');
        assert.ok(beat.sentAt >= start + delta && beat.sentAt <= start + delta + 50);
        assert.deepEqual(beat.screen, delta === 15_000 ? undefined : state.screen);
        assert.equal(beat.agents, undefined);
        assert.equal(beat.threadOwners, undefined);
      }
      state.screen = { supported: true, locked: false, lockId: null };
    }
    assert.equal(publish(26_000 + PRESENCE_FULL_MS), true);
    assert.ok(sent.shift()[1].agents);
  });
}

test('the statuses of running turns are repeated every few seconds, not every second', () => {
  const connector = Object.create(Connector.prototype);
  const sent = [];
  connector.desktopStatuses = new Map([['a', 'desktop_running'], ['b', 'completed']]);
  connector.emit = (kind, id) => sent.push(id);
  for (let second = 0; second <= 20; second += 1) connector.repeatActiveThreadStatuses(100_000 + second * 1000 + (second % 3) * 50);
  assert.deepEqual(sent, ['a', 'a', 'a', 'a', 'a']);
});
