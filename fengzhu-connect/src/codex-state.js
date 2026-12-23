'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const STATE_DB_RE = /^state_(\d+)\.sqlite$/i;

function defaultCodexHome(env = process.env) {
  return env?.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function parseTomlStringValue(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (text[0] === "'" && !text.startsWith("'''")) {
    const end = text.indexOf("'", 1);
    if (end < 1) return null;
    const rest = text.slice(end + 1).trim();
    if (rest && !rest.startsWith('#')) return null;
    return text.slice(1, end);
  }
  if (text[0] === '"' && !text.startsWith('"""')) {
    let out = '';
    let i = 1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') {
        const rest = text.slice(i + 1).trim();
        if (rest && !rest.startsWith('#')) return null;
        return out;
      }
      if (ch === '\\') {
        i += 1;
        if (i >= text.length) return null;
        const esc = text[i];
        if (esc === '\\' || esc === '"') out += esc;
        else if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'b') out += '\b';
        else if (esc === 'f') out += '\f';
        else if (esc === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) {
          out += String.fromCodePoint(parseInt(text.slice(i + 1, i + 5), 16));
          i += 4;
        } else if (esc === 'U' && /^[0-9a-fA-F]{8}$/.test(text.slice(i + 1, i + 9))) {
          const cp = parseInt(text.slice(i + 1, i + 9), 16);
          if (cp > 0x10ffff) return null;
          out += String.fromCodePoint(cp);
          i += 8;
        } else return null;
      } else {
        out += ch;
      }
      i += 1;
    }
    return null;
  }
  return null;
}

function expandCodexDirPath(value, baseHome) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(baseHome, trimmed);
}

function readTopLevelSqliteHomeFromConfig(configFile) {
  try {
    const stat = fs.statSync(configFile);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return null;
    const content = fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[')) break;
      const match = trimmed.match(/^sqlite_home\s*=\s*(.+)$/);
      if (match) return parseTomlStringValue(match[1]);
    }
  } catch { /* missing or unreadable config.toml */ }
  return null;
}

function readCodexSqliteHome(codexHome = null, env = process.env) {
  const defaultHome = defaultCodexHome(env);
  const baseHome = codexHome || defaultHome;
  const usesDefaultHome = !codexHome || path.resolve(baseHome) === path.resolve(defaultHome);
  if (usesDefaultHome && env?.CODEX_SQLITE_HOME && String(env.CODEX_SQLITE_HOME).trim()) {
    return expandCodexDirPath(env.CODEX_SQLITE_HOME, baseHome);
  }
  const configured = readTopLevelSqliteHomeFromConfig(path.join(baseHome, 'config.toml'));
  return configured ? expandCodexDirPath(configured, baseHome) : null;
}

function findStateSqliteInDir(dir) {
  if (!dir) return null;
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return null; }
  let best = null;
  let bestVersion = -1;
  for (const name of entries) {
    const match = STATE_DB_RE.exec(name);
    if (!match) continue;
    const version = Number(match[1]);
    if (!Number.isSafeInteger(version) || version < bestVersion) continue;
    const full = path.join(dir, name);
    try {
      if (!fs.statSync(full).isFile()) continue;
    } catch { continue; }
    if (version > bestVersion || (version === bestVersion && name === 'state_5.sqlite')) {
      best = full;
      bestVersion = version;
    }
  }
  return best;
}

function resolveCodexStateFile(codexHome = null, env = process.env) {
  const baseHome = codexHome || defaultCodexHome(env);
  const sqliteHome = readCodexSqliteHome(codexHome, env);
  const candidates = [];
  const seen = new Set();
  const addDir = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(dir);
  };
  addDir(sqliteHome);
  addDir(baseHome);
  if (sqliteHome) addDir(path.join(sqliteHome, 'sqlite'));
  addDir(path.join(baseHome, 'sqlite'));
  for (const dir of candidates) {
    const found = findStateSqliteInDir(dir);
    if (found) return found;
  }
  return path.join(sqliteHome || baseHome, 'state_5.sqlite');
}

function openCodexStateDb(dbFile, { timeout = 2000 } = {}) {
  const { DatabaseSync } = require('./backends/antigravity').loadSqlite();
  try {
    return new DatabaseSync(dbFile, { readOnly: true, timeout });
  } catch (error) {
    if (/timeout|option/i.test(String(error?.message || ''))) {
      const db = new DatabaseSync(dbFile, { readOnly: true });
      try { db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(timeout))}`); } catch { /* ignore */ }
      return db;
    }
    throw error;
  }
}

function tableColumns(db, table) {
  try {
    return new Set(db.prepare(`pragma table_info(${table})`).all().map((col) => col.name));
  } catch {
    return new Set();
  }
}

module.exports = {
  defaultCodexHome,
  parseTomlStringValue,
  readCodexSqliteHome,
  findStateSqliteInDir,
  resolveCodexStateFile,
  openCodexStateDb,
  tableColumns,
};
