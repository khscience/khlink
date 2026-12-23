const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('./atomic-file');
const { encryptJson, decryptJson } = require('./crypto');
const { accountThreadTag } = require('./light-mode');

const kind = 'codex.background.settings';

// Only preferences belong here. The host must establish ownership, subscriptions
// and active turns afresh after a worker handover.
class CodexSettingsStore {
  constructor(directory, key) {
    this.key = key;
    this.directory = path.join(directory, 'codex-settings', accountThreadTag(key, kind));
  }

  restore(threadState) {
    if (!fs.existsSync(this.directory)) return;
    for (const name of fs.readdirSync(this.directory)) {
      if (!/^(?:[0-9a-f]{2})+\.json$/.test(name)) continue;
      const id = Buffer.from(name.slice(0, -5), 'hex').toString('utf8');
      try {
        const frame = JSON.parse(fs.readFileSync(path.join(this.directory, name), 'utf8'));
        const row = decryptJson(this.key, { ...frame, kind, threadId: id, id });
        threadState.set(id, {
          ...threadState.get(id), settingsOverrides: row.overrides, restoreCodexSettings: true,
          ...(row.pending ? { pendingDesktopSettings: { ...row.pending, threadId: id, driverMode: 'background' } } : {}),
        });
      } catch {
        threadState.set(id, { ...threadState.get(id), invalidCodexSettings: true });
      }
    }
  }

  save(id, state, background) {
    const file = path.join(this.directory, Buffer.from(id).toString('hex') + '.json');
    if (!background) {
      fs.rmSync(file, { force: true });
      return;
    }
    const pending = state.pendingDesktopSettings;
    const fields = ['model', 'effort', 'serviceTier', 'permissionMode', 'collaborationMode'];
    const row = { overrides: state.settingsOverrides || {}, pending: pending
      ? Object.fromEntries(fields.filter(key => pending[key] !== undefined).map(key => [key, pending[key]])) : null };
    const frame = encryptJson(this.key, kind, id, id, row);
    fs.mkdirSync(this.directory, { recursive: true });
    writeFileAtomic(file, JSON.stringify(frame), { mode: 0o600 });
  }
}

module.exports = { CodexSettingsStore };
