'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const { validateLocalPath, assertReadable } = require('./files');

// A document travels in one non-replayed encrypted file.command. Even after
// base64 and the encrypted envelope, it fits the relay's 2 MiB frame.
const LIMIT = 512 * 1024;
const TYPES = new Set('txt md markdown html htm csv tsv json jsonl yaml yml xml toml log css tex rst'.split(' '));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const conflict = '电脑原文件已更改，未覆盖。手机副本已保留，请先另存再核对。';

function checkText(bytes) {
  if (bytes.length > LIMIT || !isUtf8(bytes) || bytes.includes(0))
    throw Error('仅支持回传不超过 512 KB 的 UTF-8 文本');
}

function inspect(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > LIMIT || (stat.mode & 0o111))
    throw Error('仅支持普通、非可执行的文本文件');
  if (process.platform !== 'win32' && stat.uid !== process.getuid())
    throw Error('请使用文件所属账号回传');
  return stat;
}

function replaceDocument(args) {
  if (typeof args?.path !== 'string' || !/^[a-f0-9]{64}$/.test(args.baseSha256) ||
      typeof args.data !== 'string' || args.data.length > Math.ceil(LIMIT / 3) * 4)
    throw Error('文档回传参数无效');
  const raw = validateLocalPath(args.path);
  const target = assertReadable(raw);
  const normalized = name => process.platform === 'win32' ? name.toLowerCase() : name;
  if (normalized(target) !== normalized(raw) || !TYPES.has(path.extname(target).slice(1).toLowerCase()))
    throw Error('不支持回传链接文件或此类文档');
  const next = Buffer.from(args.data, 'base64');
  if (next.toString('base64') !== args.data || hash(next) !== args.sha256) throw Error('回传内容校验失败');
  checkText(next);
  const before = inspect(target);
  const original = fs.readFileSync(target);
  checkText(original);
  const result = modifiedAt => ({ sha256: args.sha256, total: next.length, modifiedAt: Math.round(modifiedAt) });
  // A lost reply may be retried manually. Never rewrite identical content.
  if (original.equals(next)) return result(before.mtimeMs);
  if (hash(original) !== args.baseSha256) throw Error(conflict);
  if (!(before.mode & 0o222)) throw Error('电脑原文件为只读，未覆盖');
  fs.accessSync(target, fs.constants.W_OK);
  const temp = path.join(path.dirname(target), '.khlink-' + randomUUID() + '.tmp');
  let created = false;
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, next);
      if (process.platform !== 'win32') fs.fchmodSync(fd, before.mode & 0o777);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    // Recheck the original after the write, immediately before replacing it.
    const current = inspect(target);
    if (current.dev !== before.dev || current.ino !== before.ino || current.ctimeMs !== before.ctimeMs ||
        assertReadable(raw) !== target || !fs.readFileSync(target).equals(original)) throw Error(conflict);
    fs.renameSync(temp, target);
    created = false;
    return result(fs.statSync(target).mtimeMs);
  } finally {
    if (created) { try { fs.unlinkSync(temp); } catch {} }
  }
}

function saveDocument(args, sender, computer) {
  if (!sender || !computer || args?.computer !== computer) throw Error('请切回文档所属电脑后重试');
  try { return replaceDocument(args); }
  catch (error) {
    if (!error.code) throw error;
    if (error.code === 'ENOENT') throw Error('电脑原文件已移动或删除，未覆盖');
    throw Error('电脑端保存失败，请检查文件占用、权限或磁盘空间');
  }
}

module.exports = { saveDocument };
