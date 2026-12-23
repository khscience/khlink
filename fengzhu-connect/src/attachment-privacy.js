'use strict';

const os = require('node:os');
const path = require('node:path');
const { isImageAttachment } = require('./attachment-store');

// Only rewrite the machine-generated attachment note for this connector's
// own upload directory. User-written paths and the text delivered to the agent
// remain unchanged. The id keeps phone-side queue reconciliation possible.
function sanitizeUploadReferences(value) {
  if (typeof value !== 'string') return value;
  const root = path.resolve(os.tmpdir(), 'FengzhuAgentBridge', 'uploads');
  return value.replace(/(^\[(?:风筑附件|附件)\][^\r\n]*\r?\n)路径：([^\r\n]+)/gm, (whole, heading, raw) => {
    const target = raw.trim();
    if (!path.isAbsolute(target)) return whole;
    const relative = path.relative(root, target);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return whole;
    const name = path.basename(target);
    const id = name.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})-.+$/i)?.[1];
    return id ? `${heading}附件编号：${id}` : whole;
  });
}

// Attachment paths and inline data are only needed by the local sender. A
// queue snapshot or receipt must never expose them to a phone.
function publicAttachments(attachments) {
  return Array.isArray(attachments) ? attachments.filter((attachment) => attachment && typeof attachment === 'object').map((attachment) => ({
    name: attachment.name, size: attachment.size || 0, mimeType: attachment.mimeType || null,
    attachmentId: attachment.attachmentId || null, previewState: attachment.previewState || 'available',
  })) : [];
}

function attachmentContextNote(item) {
  const size = item.size > 0 ? ` (${item.size} bytes)` : '';
  return isImageAttachment(item) && item.attachmentId
    ? `[khLink 图片附件] ${item.name}${size}\n附件编号：${item.attachmentId}`
    : `[风筑附件] ${item.name}${size}\n路径：${item.path}`;
}

function publicQueueText(item) {
  if (typeof item.displayText === 'string') return sanitizeUploadReferences(item.displayText);
  let text = sanitizeUploadReferences(item.text || '');
  // Older queues persisted the generated prompt only. Remove a trailing block
  // only if it exactly matches the recorded attachment, preserving user prose.
  for (const file of [...(item.attachments || [])].reverse()) {
    if (!file?.name) continue;
    const notes = [];
    if (file.path || (file.attachmentId && isImageAttachment(file))) {
      notes.push(attachmentContextNote(file));
      if (!file.size) {
        const heading = text.split(/\r?\n\r?\n/).at(-1).split(/\r?\n/, 1)[0];
        const size = heading.match(/ \(([1-9]\d*) bytes\)$/)?.[1];
        if (size) notes.push(attachmentContextNote({ ...file, size }));
      }
    }
    if (file.path) notes.push(`[附件] ${file.name}\n路径：${file.path}`);
    if (file.attachmentId) notes.push(`[附件] ${file.name}\n附件编号：${file.attachmentId}`);
    findNote: for (const raw of notes) {
      const note = sanitizeUploadReferences(raw);
      for (const eol of ['\r\n', '\n']) {
        const block = note.replaceAll('\n', eol);
        if (text === block) { text = ''; break findNote; }
        const suffix = eol + eol + block;
        if (text.endsWith(suffix)) { text = text.slice(0, -suffix.length); break findNote; }
      }
    }
  }
  return text;
}

module.exports = { sanitizeUploadReferences, publicAttachments, attachmentContextNote, publicQueueText };
