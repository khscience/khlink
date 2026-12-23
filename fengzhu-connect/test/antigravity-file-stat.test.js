const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { conversationFileStat } = require('../src/backends/antigravity-sync');

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-stat-'));
  const file = path.join(dir, 'c.db');
  fs.writeFileSync(file, Buffer.alloc(4096, 1));
  const old = new Date('2026-09-12T15:45:04Z');
  fs.utimesSync(file, old, old);
  return { dir, file, old: fs.statSync(file).mtimeMs };
}

test('an empty WAL touched by another reader does not count as a change', () => {
  const { dir, file, old } = tempDb();
  try {
    const before = conversationFileStat(file);
    assert.deepStrictEqual(before, { mtimeMs: old, size: 4096 });
    fs.writeFileSync(file + '-wal', '');
    const touched = conversationFileStat(file);
    assert.deepStrictEqual(touched, before);
    fs.rmSync(file + '-wal');
    assert.deepStrictEqual(conversationFileStat(file), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a WAL with frames still counts by its time and size', () => {
  const { dir, file, old } = tempDb();
  try {
    fs.writeFileSync(file + '-wal', Buffer.alloc(1000, 2));
    const stat = conversationFileStat(file);
    assert.strictEqual(stat.size, 5096);
    assert.ok(stat.mtimeMs > old);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a checkpoint that rewrites the main file still counts', () => {
  const { dir, file } = tempDb();
  try {
    const before = conversationFileStat(file);
    fs.writeFileSync(file, Buffer.alloc(8192, 3));
    fs.writeFileSync(file + '-wal', '');
    const after = conversationFileStat(file);
    assert.notDeepStrictEqual(after, before);
    assert.strictEqual(after.size, 8192);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a missing database answers null', () => {
  assert.strictEqual(conversationFileStat(path.join(os.tmpdir(), 'kh-ag-stat-missing', 'x.db')), null);
});
