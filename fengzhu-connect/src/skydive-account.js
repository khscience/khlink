'use strict';

const { SkydiveShare } = require('./skydive-share');
const { createHash } = require('node:crypto');
const MAX_OPENINGS = 100;
const REMEMBER_MS = 121_000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// A live, addressed file.command shares the account's authenticated transport,
// never its durable commands, shell, desktop workbench or direct peer.
class AccountSkydive {
  constructor({ start, now = Date.now, platform = process.platform, voiceReport, onActivity } = {}) {
    if (platform === 'darwin' && !start) {
      const { MacFreefallPanel } = require('./freefall-mac');
      start = () => new MacFreefallPanel();
    }
    this.share = new SkydiveShare({ start, now, voiceReport, onActivity });
    this.now = now;
    this.platform = platform;
    this.recent = new Map();
    this.cancelledOpenings = new Map();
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
    if (this.platform === 'darwin') {
      if (!accountId || !serverUrl || (op === 'begin' &&
          (args.freefallMac !== 1 || args.preview !== 2 || args.freefall !== 1)))
        return reject('Skydive 仅支持 Windows，连接 Mac 请更新手机端并使用同账号 Freefall');
      if (!['begin', 'frame', 'piece', 'freefall', 'freefallDictate', 'freefallDictateRead', 'freefallDictateCancel', 'end', 'cancel'].includes(op))
        return reject('Mac 当前仅支持 Freefall 画面、手机听写和文字指令');
    } else if (this.platform !== 'win32') return reject('目前仅支持连接 Windows 电脑');
    const now = this.now();
    if (!Number.isSafeInteger(args.sentAt) || Math.abs(now - args.sentAt) > 60000)
      return reject('请求已过期，请检查手机和电脑的时间');

    if (op === 'begin' || op === 'cancel') {
      // Relay handling can finish a cancel before the matching begin. Remember
      // only the addressed opening for the full +/-60s request freshness window.
      // A different phone cannot close or pre-cancel this phone's share.
      for (const cache of [this.recent, this.cancelledOpenings]) {
        for (const [id, expiry] of cache) if (expiry <= now) cache.delete(id);
      }
      const opening = JSON.stringify([pc, phone, sessionId]);
      if (op === 'cancel' && !this.recent.has(sessionId) && !this.cancelledOpenings.has(opening)) {
        if (this.cancelledOpenings.size >= MAX_OPENINGS) {
          this.cancelledOpenings.delete(this.cancelledOpenings.keys().next().value);
        }
        this.cancelledOpenings.set(opening, now + REMEMBER_MS);
      }
      if (op === 'begin' && this.cancelledOpenings.has(opening)) return reject('共享申请已取消');
    }
    if (op === 'begin') {
      if (this.share.active || this.recent.has(sessionId) || this.recent.size >= MAX_OPENINGS)
        return reject('已有共享请求或请求已失效，请稍后重试');
      this.recent.set(sessionId, now + REMEMBER_MS);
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
