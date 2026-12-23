const assert = require('node:assert/strict');
const test = require('node:test');
const { performance } = require('node:perf_hooks');
const projectUsage = require('../app/src/main/assets/workbench/mobile-usage.js');

test('polling a long history never recounts old replies or resends unchanged metadata', t => {
  const project = projectUsage();
  const threads = [{ id: 'thread', backend: 'codex', busy: false }];
  const items = Array.from({ length: 120 }, (_, i) => ({ id: 'msg-' + i, type: 'agentMessage', order: i,
    createdAt: 1800000000000 + i, text: '测试🙂'.repeat(2048) + i }));
  const encoded = JSON.stringify(items);
  const original = String.prototype[Symbol.iterator];
  let scanned = 0;
  String.prototype[Symbol.iterator] = function () { scanned++; return original.call(this); };
  try {
    const started = performance.now();
    const first = project(threads, items, false);
    const initialMs = performance.now() - started;
    assert.equal(first[0].rows.length, 120);
    assert.equal(first[0].rows[0].length, 6145);
    assert.equal(scanned, 120);
    const bytes = Buffer.byteLength(JSON.stringify(first));
    assert.ok(bytes < 20 * 1024);
    let repeatMs = 0;
    for (let i = 0; i < 12; i++) {
      const decoded = JSON.parse(encoded);
      const start = performance.now();
      assert.equal(project(threads, decoded, false), null);
      repeatMs += performance.now() - start;
    }
    assert.equal(scanned, 120);
    const revised = JSON.parse(encoded);
    revised[77].text = revised[77].text.replace('🙂', '好啊');
    assert.equal(revised[77].text.length, items[77].text.length);
    assert.equal(project(threads, revised, false)[0].rows[77].length, first[0].rows[77].length + 1);
    assert.equal(scanned, 121);
    t.diagnostic(`120 replies, ${Buffer.byteLength(encoded)} source bytes, ${bytes} bridge bytes, first ${initialMs.toFixed(1)} ms, repeat avg ${(repeatMs / 12).toFixed(1)} ms`);
  } finally {
    String.prototype[Symbol.iterator] = original;
  }
});

test('group projections keep member IDs, native order, and trustworthy clocks separate', () => {
  const project = projectUsage();
  const members = ['a', 'b'].map(id => ({ id, backend: 'codex', busy: false }));
  const entries = ['a', 'b'].flatMap(id => [2, 1].map(order => ({
    id: id + ':row' + order, threadId: id, kind: 'agent', at: 1800000000000,
    text: '正文', order,
  })));
  const projected = project(members, entries, true);
  assert.deepEqual(projected.map(t => [t.id, t.rows.map(r => r.id)]), [['a', ['row1', 'row2']], ['b', ['row1', 'row2']]]);
  assert.ok(projected.every(t => t.rows.every(r => r.at === 0 && r.length === 0 && r.truncated)));
  assert.equal(project(members, structuredClone(entries), true), null);
  assert.equal(project([{ ...members[0], busy: true }], entries, true)[0].busy, true);
  assert.deepEqual(project([], [], false), []);
});
