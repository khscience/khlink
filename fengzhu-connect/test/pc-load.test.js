const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PcLoad, cpuPercent, gpuPercent } = require('../src/pc-load');

test('CPU share comes from the idle time between two samples', () => {
  assert.equal(cpuPercent({ idle: 1000, total: 2000 }, { idle: 1250, total: 3000 }), 75);
  assert.equal(cpuPercent({ idle: 5, total: 10 }, { idle: 5, total: 10 }), null);
});

test('GPU share is the busiest GPU of an nvidia-smi line', () => {
  assert.equal(gpuPercent('95'), 95);
  assert.equal(gpuPercent('12\n70'), 70);
  assert.equal(gpuPercent('[N/A]'), null);
  assert.equal(gpuPercent('[N/A]\r\n'), null);
  assert.equal(gpuPercent(' \r\n'), null);
  assert.equal(gpuPercent(' 0\r\n'), 0);
});

test('GPU readings follow the actual process interval and never outlive a stopped sampler', t => {
  const children = [];
  const load = new PcLoad({ intervalMs: 20, spawnFn() {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} });
    children.push(child);
    return child;
  } });
  t.after(() => load.stop());
  load.start();
  load.at = Date.now();
  children[0].stdout.emit('data', '0, 88\r\n1, 1');
  children[0].stdout.emit('data', '2\r\n');
  assert.equal(load.snapshot().gpu, 88, 'a second GPU in the same sample must not hide the busiest GPU');
  load.gpuAt -= 200;
  assert.equal(load.snapshot().gpu, 88, 'nvidia-smi cannot emit samples faster than once a second');
  children[0].stdout.emit('data', '0, [N/A]\r\n1, 0\r\n');
  assert.equal(load.snapshot().gpu, 0, 'the previous poll and device index are excluded');
  children[0].stdout.emit('data', '0, [N/A]\r\n1, [N/A]\r\n');
  assert.equal(load.snapshot().gpu, null);
  children[0].stdout.emit('data', '0, 45\n1, 65\n');
  assert.equal(load.snapshot().gpu, 65);
  load.gpuAt -= 5000;
  assert.equal(load.snapshot().gpu, null, 'old GPU samples must expire');
  load.stop();
  assert.equal(load.snapshot(), null);
  load.start();
  assert.equal(children.length, 2);
  load.at = Date.now();
  children[1].stdout.emit('data', '7\n');
  children[0].stdout.emit('data', '99\n');
  assert.equal(load.snapshot().gpu, 7, 'late bytes from a previous run are ignored');
});

test('one long-lived nvidia-smi feeds the GPU value; a machine without one reports null', async () => {
  const spawned = [];
  const fakeSpawn = (cmd, args) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.kill = () => child.emit('exit', 0);
    spawned.push({ cmd, args, child });
    return child;
  };
  const load = new PcLoad({ intervalMs: 20, spawnFn: fakeSpawn });
  load.start();
  assert.equal(spawned.length, 1);
  assert.ok(spawned[0].args.includes('-l'), 'nvidia-smi repeats by itself instead of being restarted');
  spawned[0].child.stdout.emit('data', '42\n');
  await new Promise((resolve) => setTimeout(resolve, 60));
  const snap = load.snapshot();
  assert.equal(snap.gpu, 42);
  assert.ok(Number.isInteger(snap.cpu) && snap.cpu >= 0 && snap.cpu <= 100);
  assert.ok(Number.isInteger(snap.mem) && snap.mem > 0 && snap.mem <= 100);
  load.stop();
  assert.equal(spawned.length, 1, 'stopping does not start another nvidia-smi');

  const missing = new PcLoad({ intervalMs: 20, spawnFn: () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); setImmediate(() => c.emit('error', new Error('ENOENT'))); return c; } });
  missing.start();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(missing.snapshot().gpu, null);
  missing.stop();
});
