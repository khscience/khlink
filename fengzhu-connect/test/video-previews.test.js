'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { VideoPreviews, ffmpegArgs, seconds } = require('../src/video-previews');

function fakeSpawn(behaviour) {
  const calls = [];
  const spawn = (command, args) => {
    calls.push({ command, args });
    const child = new EventEmitter(); child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {};
    setImmediate(() => {
      const outcome = behaviour(args, calls.length);
      child.stderr.emit('data', 'Duration: 00:01:40.00, start: 0\n');
      child.stderr.emit('data', 'frame= 10 time=00:00:50.00 bitrate=1\n');
      if (outcome.bytes != null) fs.writeFileSync(args[args.length - 1], Buffer.alloc(outcome.bytes));
      child.emit('close', outcome.code ?? 0);
    });
    return child;
  };
  return { spawn, calls };
}

function setup(behaviour, sourceBytes = 1000) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-preview-'));
  const source = path.join(root, 'render-1080p.mp4');
  fs.writeFileSync(source, Buffer.alloc(sourceBytes));
  const fake = fakeSpawn(behaviour);
  const lines = [];
  const previews = new VideoPreviews({ dir: path.join(root, 'previews'), spawn: fake.spawn, minSourceBytes: 100, log: (line) => lines.push(line) });
  return { root, source, previews, calls: fake.calls, lines };
}

async function settle(previews, source) {
  for (let i = 0; i < 50; i += 1) {
    const result = previews.request(source);
    if (result.status !== 'pending') return result;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('still pending');
}

test('a big video is converted once and then served as a ready copy', async () => {
  const { source, previews, calls, lines } = setup(() => ({ bytes: 100 }));
  const first = previews.request(source);
  assert.equal(first.status, 'pending');
  assert.equal(first.sourceTotal, 1000);
  assert.equal(previews.request(source).status, 'pending', 'asking again does not start a second conversion');
  const ready = await settle(previews, source);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.total, 100);
  assert.ok(ready.path.endsWith('.mp4'));
  assert.equal(fs.statSync(ready.path).size, 100);
  assert.equal(calls.length, 1);
  assert.equal(previews.request(source).path, ready.path);
  assert.equal(calls.length, 1, 'a ready copy is not made again');
  assert.match(lines.join('\n'), /video preview render-1080p\.mp4 .* -> .*h264_nvenc/);
});

test('an edited render gets a new copy', async () => {
  const { source, previews, calls } = setup(() => ({ bytes: 100 }));
  const first = await settle(previews, source);
  fs.writeFileSync(source, Buffer.alloc(1200));
  const second = await settle(previews, source);
  assert.notEqual(second.path, first.path);
  assert.equal(calls.length, 2);
});

test('small files and other types are fetched as they are', () => {
  const { root, previews } = setup(() => ({ bytes: 1 }), 50);
  assert.deepEqual(previews.request(path.join(root, 'render-1080p.mp4')), { status: 'original', reason: 'small', sourceTotal: 50 });
  const text = path.join(root, 'notes.md'); fs.writeFileSync(text, 'x');
  assert.equal(previews.request(text).reason, 'not-video');
});

test('the hardware encoder falls back to libx264, and a failure falls back to the original once', async () => {
  const fallback = setup((args) => (args.includes('h264_nvenc') ? { code: 1 } : { bytes: 100 }));
  const ready = await settle(fallback.previews, fallback.source);
  assert.equal(ready.status, 'ready');
  assert.deepEqual(fallback.calls.map((call) => call.args.includes('h264_nvenc') ? 'nvenc' : 'x264'), ['nvenc', 'x264']);

  const broken = setup(() => ({ code: 1 }));
  const failed = await settle(broken.previews, broken.source);
  assert.equal(failed.status, 'original');
  assert.equal(failed.reason, 'failed');
  assert.equal(broken.previews.request(broken.source).status, 'pending', 'asking later tries again');
});

test('a copy that saves too little is skipped for good', async () => {
  const { source, previews, calls } = setup(() => ({ bytes: 900 }));
  const result = await settle(previews, source);
  assert.equal(result.status, 'original');
  assert.equal(result.reason, 'no-saving');
  assert.equal(previews.request(source).reason, 'no-saving');
  assert.equal(calls.length, 1);
});

test('progress comes from ffmpeg time against the duration', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-preview-'));
  const source = path.join(root, 'a.mov'); fs.writeFileSync(source, Buffer.alloc(1000));
  const spawn = (command, args) => {
    const child = new EventEmitter(); child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {};
    setImmediate(() => child.stderr.emit('data', 'Duration: 00:01:40.00, start\nframe= 1 time=00:00:25.00 x\n'));
    gate.then(() => { fs.writeFileSync(args[args.length - 1], Buffer.alloc(10)); child.emit('close', 0); });
    return child;
  };
  const previews = new VideoPreviews({ dir: path.join(root, 'p'), spawn, minSourceBytes: 1, log: () => {} });
  previews.request(source);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(previews.request(source).progress, 0.25);
  release();
  assert.equal((await settle(previews, source)).status, 'ready');
});

test('ffmpeg arguments keep the aspect ratio, cap the size and put the index first', () => {
  const args = ffmpegArgs('D:\\in.mp4', 'D:\\out.mp4', 'libx264');
  assert.ok(args.includes('+faststart'));
  assert.match(args[args.indexOf('-vf') + 1], /min\(1280,iw\)/);
  assert.equal(args[args.length - 1], 'D:\\out.mp4');
  assert.equal(seconds('00:01:02.50'), 62.5);
  assert.equal(seconds('nope'), null);
});

test('copies unused for two weeks are pruned', async () => {
  const { source, previews } = setup(() => ({ bytes: 100 }));
  const ready = await settle(previews, source);
  const old = new Date(Date.now() - 15 * 24 * 60 * 60_000);
  fs.utimesSync(ready.path, old, old);
  previews.prune();
  assert.equal(fs.existsSync(ready.path), false);
  assert.equal(fs.existsSync(path.dirname(ready.path)), false);
  assert.match(path.basename(ready.path), /^render-1080p-720p预览\.mp4$/);
});
