'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FileReadStats, replyBytes } = require('../src/file-read-stats');
const { FILE_BLOB } = require('../src/crypto');

test('hourly report names the biggest files, the phone, and repeated fetches', () => {
  let now = 0; const lines = [];
  const stats = new FileReadStats((line) => lines.push(line), { now: () => now, intervalMs: 1000 });
  const chunk = (offset) => ({ path: 'C:\\work\\shot.png', offset, total: 1048576, [FILE_BLOB]: Buffer.alloc(524288) });
  for (const round of [0, 1]) for (const offset of [0, 524288]) {
    stats.add('file.read', { path: 'C:\\work\\shot.png', offset, size: 524288 }, chunk(offset), replyBytes(chunk(offset)), '43769a17-2397');
  }
  stats.add('file.read', { path: 'C:\\work\\a.md', offset: 0, size: 1 }, { path: 'C:\\work\\a.md', offset: 0, total: 9 }, 1, '43769a17');
  stats.add('file.historyDetailPart', { threadId: '01a1ef96-9407-77aa', id: 'item-7', offset: 0 }, { id: 'item-7', total: 10, chunk: 'abcdefghij' }, 10, '2a82123e');
  assert.equal(lines.length, 0);
  now = 1000;
  stats.add('file.read', { path: 'C:\\work\\b.txt', offset: 0, size: 524288 }, { path: 'C:\\work\\b.txt', offset: 0, total: 3, data: 'YWJj' }, 3, '2a82123e');
  assert.equal(lines.length, 1);
  const line = lines[0];
  assert.match(line, /phone file reads since .*: sent 2\.00 MB in 6 requests/);
  assert.match(line, /read 2\.00 MB \(5\)/);
  assert.match(line, /historyDetailPart 0\.00 MB \(1\)/);
  assert.match(line, /1 freshness checks; 1 fetched more than once/);
  assert.match(line, /top shot\.png 2\.00 MB of 1\.00 MB x2 by 43769a17/);
  assert.match(line, /detail 01a1ef96-9407-77\/item-7/);
});

test('reply sizes come from the binary blob, base64 data or a detail chunk', () => {
  assert.equal(replyBytes({ [FILE_BLOB]: Buffer.alloc(7) }), 7);
  assert.equal(replyBytes({ data: 'YWJjZA==' }), 6);
  assert.equal(replyBytes({ chunk: 'xyz' }), 3);
  assert.equal(replyBytes(null), 0);
});

test('shutdown report with nothing fetched writes nothing', () => {
  const lines = [];
  new FileReadStats((line) => lines.push(line)).report();
  assert.deepEqual(lines, []);
});

test('a chunk sent again is counted as resent, a new offset is not', () => {
  let now = 0; const lines = [];
  const stats = new FileReadStats((line) => lines.push(line), { now: () => now, intervalMs: 1000, tickMs: 0 });
  const send = (offset) => stats.add('file.read', { path: 'C:\v\clip.mp4', offset, size: 524288 },
    { path: 'C:\v\clip.mp4', offset, total: 1048576, [FILE_BLOB]: Buffer.alloc(524288) }, 524288, '2a82123e');
  send(0); send(524288); send(524288);
  now = 1000; stats.tick();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /sent 1\.50 MB in 3 requests/);
  assert.match(lines[0], /0 fetched more than once; resent 0\.50 MB;/);
  assert.match(lines[0], /clip\.mp4 1\.50 MB of 1\.00 MB x1 resent 0\.50 MB by 2a82123e/);
});

test('the report is written on time by the timer, without waiting for another read', async () => {
  let now = 0; const lines = [];
  const stats = new FileReadStats((line) => lines.push(line), { now: () => now, intervalMs: 1000, tickMs: 5 });
  try {
    stats.add('file.read', { path: 'C:\a.bin', offset: 0, size: 524288 }, { path: 'C:\a.bin', offset: 0, total: 3, data: 'YWJj' }, 3, '43769a17');
    now = 1000;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /a\.bin 0\.00 MB of 0\.00 MB x1 by 43769a17/);
  } finally { stats.stop(); }
});
