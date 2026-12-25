'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { SkydiveShare } = require('../src/skydive-share');
const { unpackVoice } = require('../src/skydive-adpcm');

// Written by SkydivePackTest.kt: six blocks of a 220 + 1700 Hz tone.
const packets = fs.readFileSync(path.join(__dirname, 'fixtures/skydive-packed-voice.txt'), 'utf8').trim()
  .split(/\r?\n/).map(line => ({ slot: Number(line.split(' ')[0]), adpcm: line.split(' ')[1] }));

test('decodes what the phone encodes, with speech quality to spare', () => {
  assert.deepEqual(packets.map(p => p.slot), [3, 6]);
  let signal = 0, noise = 0, at = 0;
  for (const { adpcm } of packets) for (const block of unpackVoice(adpcm)) {
    assert.equal(block.length, 2560);
    const pcm = Buffer.from(block, 'base64');
    for (let i = 0; i < 960; i++, at++) {
      const wanted = Math.trunc(6000 * (Math.sin(2 * Math.PI * 220 * at / 16000) + 0.4 * Math.sin(2 * Math.PI * 1700 * at / 16000)));
      if (at < 100) continue; // the step size starts at its smallest
      signal += wanted ** 2; noise += (pcm.readInt16LE(i * 2) - wanted) ** 2;
    }
  }
  const db = 10 * Math.log10(signal / noise);
  assert.ok(db > 20, `${db.toFixed(1)} dB`);
});

test('refuses malformed packets', () => {
  const good = Buffer.from(packets[0].adpcm, 'base64');
  const edit = fn => { const b = Buffer.from(good); fn(b); return b.toString('base64'); };
  for (const bad of [undefined, 5, '', '***', good.subarray(0, 900).toString('base64'), edit(b => { b[3] = 0; }),
    edit(b => { b[3] = 2; }), edit(b => { b[3] = 200; }), edit(b => { b[2] = 89; }), 'A'.repeat(5000)]) assert.equal(unpackVoice(bad), null);
});

async function open(t) {
  const state = { now: 1000, writes: [], report: null, result: true };
  const share = new SkydiveShare({ now: () => state.now, voiceReport: r => { state.report = r; }, start: () => ({
    read: async cmd => cmd.op === 'begin' ? { state: 'pending' } : { state: 'sharing', jpeg: 'x', voice: 'ready', allowed: [] },
    audio: async cmd => { state.writes.push(cmd); return state.result; }, close() {},
  }) });
  t.after(() => share.close());
  const { lease } = await share.handle({ op: 'begin', attempt: 1 });
  await share.handle({ op: 'frame', seq: 1, lease });
  const stream = randomUUID();
  const opened = await share.handle({ op: 'voiceOpen', lease, stream, n: 0, sentAt: state.now });
  assert.equal(opened.packed, 1, 'offers the packed form');
  let n = 0;
  return Object.assign(state, { share, lease, stream,
    voice: extra => share.handle({ op: 'voice', lease, stream, n: ++n, sentAt: state.now, ...extra }),
    frame: seq => share.handle({ op: 'frame', seq, lease }),
    written: () => state.writes.filter(w => w.op === 'voice').length });
}

test('writes every block in order and keeps a pause alive without writing', async t => {
  const s = await open(t);
  s.now += 180;
  assert.deepEqual(await s.voice(packets[0]), { stream: s.stream, n: 1 });
  s.now += 180;
  await s.voice(packets[1]);
  assert.deepEqual(s.writes.slice(1).map(w => w.pcm), packets.flatMap(p => unpackVoice(p.adpcm)));
  // Twenty seconds of silence: far beyond the four-second limit for no data.
  let slot = 6;
  for (let i = 0; i < 13; i++) {
    s.now += 1500; slot += 25;
    if (i % 4 === 3) await s.frame(2 + (i >> 2));
    assert.equal((await s.voice({ slot, adpcm: '' })).quiet, true);
  }
  assert.equal(s.written(), 6);
  // Speaking again: 300 ms from before the first sound come in one burst.
  s.now += 360; slot += 6;
  assert.equal((await s.voice({ slot: slot - 3, adpcm: packets[0].adpcm })).skipped, undefined);
  assert.equal((await s.voice({ slot, adpcm: packets[1].adpcm })).skipped, undefined);
  assert.equal(s.written(), 12);
  await s.share.handle({ op: 'voiceClose', lease: s.lease, stream: s.stream });
  assert.equal(s.report.quiet, 13);
  assert.equal(s.report.stale, 0);
  assert.equal(s.report.gaps, 0);
  assert.equal(s.report.seconds, 20);
});

test('drops speech that arrives late and refuses mixed or repeated packets', async t => {
  const s = await open(t);
  s.now += 180;
  await s.voice(packets[0]);
  const sentAt = s.now + 180;
  s.now += 2500;
  assert.equal((await s.voice({ ...packets[1], sentAt })).skipped, true);
  assert.equal(s.written(), 3);
  for (const bad of [{ slot: 6, adpcm: packets[1].adpcm }, { slot: 9, adpcm: 'AAAA' }, { slot: 5000, adpcm: '' },
    { pcm: Buffer.alloc(1920).toString('base64') }]) {
    const other = await open(t);
    other.now += 180;
    await other.voice(packets[0]);
    if (bad.slot === 6) bad.slot = 3;
    await assert.rejects(other.voice(bad));
  }
});
