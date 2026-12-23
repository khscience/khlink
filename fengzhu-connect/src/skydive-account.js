'use strict';

const { SkydiveShare } = require('./skydive-share');
const { createHash } = require('node:crypto');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// A live, addressed file.command shares the account's authenticated transport,
// never its durable commands, shell, desktop workbench or direct peer.
class AccountSkydive {
  constructor({ start, now = Date.now, platform = process.platform, voiceReport } = {}) {
    this.share = new SkydiveShare({ start, now, voiceReport });
    this.now = now;
    this.platform = platform;
    this.recent = new Map();
    this.owner = null;
  }

  close() {
    this.owner = null;
    this.share.close();
  }

  async receive({ socket, pc, frame, payload, reply, accountId, serverUrl }) {
    const phone = frame.sourceDeviceId;
    const { args, requestId } = payload;
    if (!socket || !pc || !phone || pc === phone || frame.targetDeviceId !== pc ||
        frame.kind !== 'file.command' || frame.threadId || frame.sequence !== 0 ||
        args?.pcId !== pc || args.phoneId !== phone || !uuid.test(args.sessionId) ||
        typeof requestId !== 'string' || !requestId.startsWith('sky-') || !uuid.test(requestId.slice(4))) return;
    const { sessionId, op } = args;
    const respond = value => reply({ requestId, sessionId, ...value });
    const reject = error => respond({ ok: false, error });
    if (this.platform !== 'win32') return reject('目前仅支持连接 Windows 电脑');
    const now = this.now();
    if (!Number.isSafeInteger(args.sentAt) || Math.abs(now - args.sentAt) > 60000)
      return reject('请求已过期，请检查手机和电脑的时间');

    if (op === 'begin') {
      for (const [id, expiry] of this.recent) if (expiry <= now) this.recent.delete(id);
      if (this.share.active || this.recent.has(sessionId) || this.recent.size >= 100)
        return reject('已有共享请求或请求已失效，请稍后重试');
      this.recent.set(sessionId, now + 121000);
      this.owner = { socket, phone, pc, sessionId };
    }
    const owner = this.owner;
    if (!owner || owner.socket !== socket || owner.phone !== phone || owner.pc !== pc || owner.sessionId !== sessionId)
      return reject('共享连接已切换，请重新连接');
    if (op === 'cancel') { this.close(); return; }
    let response;
    try {
      // The app's local attempt counter resets when Android reclaims it.
      // Use a connector-local counter after validating the unique opening.
      // Never derive reusable consent from request fields alone. The relay
      // stamps sourceDeviceId from its authenticated socket, checked above.
      const identity = op === 'begin' && accountId && serverUrl
        ? createHash('sha256').update(JSON.stringify(['sky-v1', serverUrl, accountId, pc, phone])).digest('hex')
        : undefined;
      const result = await this.share.handle(op === 'begin' ? { ...args, attempt: this.share.attempt + 1 } : args, identity);
      response = { ok: true, result };
    } catch (error) {
      response = { ok: false, error: error.publicReason || '电脑已停止共享，请重新连接' };
    }
    if (owner !== this.owner) return;
    if (!this.share.active) this.owner = null;
    respond(response);
  }
}

module.exports = { AccountSkydive };
