'use strict';

// Per-conversation update-reminder mute state (LWW per threadId).
// Synced between phone and desktop through connector presence, `thread.mute`,
// and `/workbench/threads/:id/mute`, and mirrored to `status.json` so native
// Windows desktop notifications stay quiet even while the window is hidden.
const fs = require('node:fs');
const path = require('node:path');

const MAX_ENTRIES = 500;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60_000;

function normalizeThreadId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) return '';
  return id;
}

class MutedThreadsStore {
  constructor(home, { now = Date.now } = {}) {
    this.file = home ? path.join(home, 'muted-threads.json') : null;
    this.now = now;
    this.entries = new Map(); // threadId -> { muted: boolean, changedAt: number }
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const source = raw?.entries && typeof raw.entries === 'object' ? raw.entries : {};
      for (const [rawId, entry] of Object.entries(source)) {
        const id = normalizeThreadId(rawId);
        if (!id || !entry || typeof entry !== 'object') continue;
        const muted = entry.muted === true;
        const changedAt = Number(entry.changedAt) || 0;
        if (changedAt <= 0 && !muted) continue;
        this.entries.set(id, { muted, changedAt: Math.max(0, Math.floor(changedAt)) });
      }
      this.prune();
    } catch {
      this.entries.clear();
    }
  }

  prune() {
    const cutoff = this.now() - TOMBSTONE_TTL_MS;
    for (const [id, entry] of this.entries) {
      if (!entry.muted && entry.changedAt > 0 && entry.changedAt < cutoff) {
        this.entries.delete(id);
      }
    }
    if (this.entries.size > MAX_ENTRIES) {
      const sorted = [...this.entries.entries()].sort((a, b) => {
        if (a[1].muted !== b[1].muted) return a[1].muted ? -1 : 1;
        return (b[1].changedAt || 0) - (a[1].changedAt || 0);
      });
      this.entries = new Map(sorted.slice(0, MAX_ENTRIES));
    }
  }

  save() {
    if (!this.file) return;
    this.prune();
    const payload = JSON.stringify({
      version: 1,
      entries: Object.fromEntries(this.entries),
    }) + '\n';
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      fs.writeFileSync(this.file, payload, 'utf8');
    }
  }

  isMuted(threadId) {
    const id = normalizeThreadId(threadId);
    return Boolean(id && this.entries.get(id)?.muted === true);
  }

  mutedIds() {
    const ids = [];
    for (const [id, entry] of this.entries) {
      if (entry.muted === true) ids.push(id);
    }
    return ids.sort();
  }

  entriesObject() {
    this.prune();
    const out = {};
    for (const [id, entry] of this.entries) {
      out[id] = { muted: entry.muted === true, changedAt: Number(entry.changedAt) || 0 };
    }
    return out;
  }

  snapshot() {
    return {
      ids: this.mutedIds(),
      entries: this.entriesObject(),
    };
  }

  set(threadId, muted, changedAt = this.now()) {
    const id = normalizeThreadId(threadId);
    if (!id) throw new Error('无效的对话标识');
    const ts = Number.isFinite(Number(changedAt)) && Number(changedAt) > 0
      ? Math.floor(Number(changedAt))
      : Math.floor(this.now());
    const nextMuted = Boolean(muted);
    const prev = this.entries.get(id);
    if (prev && ts < prev.changedAt) {
      return { applied: false, changed: false, threadId: id, muted: prev.muted, changedAt: prev.changedAt };
    }
    if (prev && ts === prev.changedAt && prev.muted === nextMuted) {
      return { applied: true, changed: false, threadId: id, muted: prev.muted, changedAt: prev.changedAt };
    }
    const changed = (prev?.muted === true) !== nextMuted;
    this.entries.set(id, { muted: nextMuted, changedAt: ts });
    this.save();
    return { applied: true, changed, threadId: id, muted: nextMuted, changedAt: ts };
  }
}

module.exports = { MutedThreadsStore };
