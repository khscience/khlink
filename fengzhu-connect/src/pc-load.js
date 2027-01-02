// How busy the computer is, for the phone's three load rings (CPU, GPU,
// memory). Kept cheap: CPU and memory come from Node's own counters every few
// seconds (no process started); the GPU from one long-lived `nvidia-smi -l`
// that prints a line per interval, instead of starting a process each time.
const os = require('node:os');
const { spawn } = require('node:child_process');

const percent = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null);

function cpuTimes() {
  let idle = 0; let total = 0;
  for (const cpu of os.cpus()) {
    for (const [kind, ms] of Object.entries(cpu.times)) { total += ms; if (kind === 'idle') idle += ms; }
  }
  return { idle, total };
}

/** CPU use between two samples of cpuTimes(), in percent. */
function cpuPercent(before, after) {
  const total = after.total - before.total;
  return total > 0 ? percent(100 * (1 - (after.idle - before.idle) / total)) : null;
}

/** GPU utilisation from an `nvidia-smi --format=csv,noheader,nounits` line (busiest GPU). */
function gpuPercent(line) {
  const values = String(line).split(/[,\r\n]+/).map(part => part.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
  return values.length ? percent(Math.max(...values)) : null;
}

class PcLoad {
  constructor({ intervalMs = 5_000, spawnFn = spawn, log = () => {} } = {}) {
    this.intervalMs = intervalMs; this.spawnFn = spawnFn; this.log = log;
    this.cpu = null; this.gpu = null; this.mem = null; this.at = 0;
    this.gpuFailures = 0; this.gpuAt = 0;
    // nvidia-smi -l accepts whole seconds even if CPU samples are more frequent.
    this.gpuIntervalMs = Math.max(1, Math.round(intervalMs / 1000)) * 1000;
  }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.gpuFailures = 0;
    let previous = cpuTimes();
    const sample = () => {
      const now = cpuTimes();
      this.cpu = cpuPercent(previous, now); previous = now;
      const total = os.totalmem();
      this.mem = total > 0 ? percent(100 * (1 - os.freemem() / total)) : null;
      this.at = Date.now();
    };
    this.timer = setInterval(sample, this.intervalMs);
    this.timer.unref?.();
    this.startGpu();
  }

  startGpu() {
    if (this.stopped || this.gpuChild || this.gpuFailures >= 3) return;
    const seconds = this.gpuIntervalMs / 1000;
    let child;
    try {
      child = this.spawnFn('nvidia-smi', ['--query-gpu=index,utilization.gpu', '--format=csv,noheader,nounits', '-l', String(seconds)],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { this.gpuFailures += 1; return; }
    this.gpuChild = child;
    // A helper process must not keep Node alive on its own (tests, shutdown).
    child.unref?.(); child.stdout?.unref?.();
    // A reload or crash leaves through process.exit without stop(); on Windows
    // the child then outlives us (one ran for two days). Kill it on any exit.
    if (!this.exitHook) {
      this.exitHook = () => { try { this.gpuChild?.kill(); } catch { /* gone */ } };
      process.once('exit', this.exitHook);
    }
    let buffer = '';
    const seen = new Set();
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => {
      if (this.gpuChild !== child || this.stopped) return;
      const now = Date.now();
      buffer += chunk; let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
        if (!line) continue;
        // One row per GPU, even when stdout splits or combines samples.
        // Seeing a GPU twice starts a new poll. Never count a GPU index as load.
        const pair = line.match(/^\s*(\d+)\s*,\s*(.*)$/);
        const id = pair ? pair[1] : 'single';
        if (!seen.size || seen.has(id)) {
          seen.clear();
          this.gpu = null;
        }
        seen.add(id);
        const value = gpuPercent(pair ? pair[2] : line);
        if (value !== null) {
          this.gpu = this.gpu === null ? value : Math.max(this.gpu, value);
          this.gpuAt = now;
          this.gpuFailures = 0;
        }
      }
    });
    const retry = () => {
      if (this.gpuChild !== child) return;
      this.gpuChild = null; this.gpu = null;
      if (this.stopped) return;
      this.gpuFailures += 1; // no NVIDIA GPU / driver: give up after a few tries
      this.gpuRetry = setTimeout(() => this.startGpu(), 60_000);
      this.gpuRetry.unref?.();
    };
    child.on('error', retry); child.on('exit', retry);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.gpuRetry); this.gpuRetry = null;
    this.at = this.gpuAt = 0;
    this.gpu = null;
    clearInterval(this.timer); this.timer = null;
    try { this.gpuChild?.kill(); } catch { /* gone */ }
    this.gpuChild = null;
    if (this.exitHook) { process.removeListener('exit', this.exitHook); this.exitHook = null; }
  }

  /** Latest sample for the phone; null before the first one. GPU null without an NVIDIA GPU. */
  snapshot() {
    if (!this.at) return null;
    const gpuFresh = this.gpuAt && Date.now() - this.gpuAt < 4 * this.gpuIntervalMs;
    return { cpu: this.cpu, gpu: gpuFresh ? this.gpu : null, mem: this.mem, at: this.at };
  }
}

module.exports = { PcLoad, cpuPercent, gpuPercent };
