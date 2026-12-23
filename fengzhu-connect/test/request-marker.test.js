'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { encodeClaudeRequestMarker, encodeRequestMarker, requestMarkerId, stripRequestMarker, stripClaudeRequestMarker } = require('../src/request-marker');

test('Claude markers round-trip every UUID without characters removed by its editor', () => {
  for (const id of ['00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff', ...Array.from({length:100}, () => crypto.randomUUID())]) {
    const marker = encodeClaudeRequestMarker(id);
    assert.equal(marker.length, 83);
    assert.ok(!marker.includes('\u200b'));
    assert.equal(requestMarkerId('hello' + marker), id);
    assert.equal(stripRequestMarker('hello' + marker), 'hello');
  }
  assert.equal(encodeClaudeRequestMarker('invalid'), null);
});

test('existing Codex markers remain unchanged', () => {
  const id = '99c127c1-7b9d-422e-8d13-afc09014675f';
  const marker = encodeRequestMarker(id);
  assert.equal(marker.length, 66);
  assert.equal(requestMarkerId(marker), id);
  assert.equal(stripRequestMarker('hello' + marker), 'hello');
});

test('untagged desktop messages keep their original whitespace', () => {
  assert.equal(stripClaudeRequestMarker('  first\n  second\n'), '  first\n  second\n');
});
