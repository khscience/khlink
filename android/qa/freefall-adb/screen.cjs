'use strict';

// Fixed data only. Neither captures a desktop nor starts Freefall.
const assert = require('node:assert/strict');

// Compare what Android sent with what actually reached the Windows panel.
// The desktop is still awaiting consent on the first frame request.
function launchCase(mode) {
  const packets = [], panel = [];
  return {
    async read(cmd) {
      panel.push(cmd.listen);
      return panel.length <= 2 ? { state: 'pending' }
        : { state: 'sharing', jpeg: 'ZmFrZQ==', allowed: ['listen'] };
    },
    async route(packet, dispatch, reply) {
      if (packet.op !== 'end') {
        assert.equal(packet.op, packets.length === 0 ? 'begin' : 'frame');
        packets.push(packet.listen);
      }
      reply(await dispatch());
    },
    verify() {
      const listen = mode === 'launch-listen';
      assert.deepEqual(packets, [undefined, listen || undefined, undefined, undefined]);
      assert.deepEqual(panel, [false, listen, false, false]);
      console.log(mode, { panel });
    },
  };
}

// No microphone or application is opened. Keep both input providers
// available and model a desktop finishing its unmute during a frame pull.
function switchCase(mode) {
  const panel = [];
  return {
    async read(cmd) {
      panel.push(cmd.op);
      assert.equal(cmd.listen, panel.length === 2);
      if (cmd.op === 'begin') return { state: 'pending' };
      const ready = mode === 'switch-ready' || (mode === 'switch-late' && panel.length >= 3);
      const pending = !ready && !panel.includes('cancelListen');
      return { state: 'sharing', jpeg: 'ZmFrZQ==', voice: ready ? 'ready' : 'input',
        allowed: pending ? ['draft', 'cancelListen'] : ['draft'],
        receipt: cmd.op === 'cancelListen' ? 'cancelled' : undefined };
    },
    async route(packet, dispatch, reply) {
      assert.ok(['begin', 'frame', 'cancelListen', 'end'].includes(packet.op));
      assert.equal(packet.text, undefined);
      const result = await dispatch();
      if (result.state === 'sharing') assert.ok(result.allowed.includes('freefall'));
      reply(result);
    },
    verify() {
      assert.deepEqual(panel, ['begin', 'frame', 'frame', mode === 'switch-pending' ? 'cancelListen' : 'frame']);
      console.log(mode, { panel });
    },
  };
}

module.exports = function screenCase(mode) {
  if (mode.startsWith('switch-')) return switchCase(mode);
  if (mode.startsWith('launch-')) return launchCase(mode);
  const edge = mode === 'screen-request' ? 2560 : 3840;
  const last = mode === 'screen-last' ? 2 : 1;
  let drafts = 0, replacements = 0, resumed = 0;
  let delayed, slow, release, original, fresh;
  const image = { state: 'sharing', jpeg: 'ZmFrZQ==', allowed: [] };
  return {
    async read(cmd) {
      if (cmd.op === 'begin') return { ...image, allowed: ['draft'] };
      if (cmd.op === 'draft') {
        assert.equal(++drafts, 1);
        assert.equal(cmd.text, '向下');
        assert.equal(cmd.maxEdge, edge);
        return { ...image, jpeg: 'A'.repeat(360000), parts: last + 1, receipt: 'drafted' };
      }
      if (cmd.op === 'piece') {
        if (mode === 'screen-slow') await new Promise(resolve => { release = resolve; });
        return { ...image, piece: cmd.piece, jpeg: cmd.piece === last ? image.jpeg : 'A'.repeat(360000) };
      }
      assert.equal(cmd.op, 'frame');
      // A complete image is a usable delta base. A replacement must be self-contained.
      assert.equal(cmd.delta, mode === 'screen-full');
      assert.equal(cmd.text, undefined);
      return image;
    },
    async route(packet, dispatch, reply) {
      if (packet.op === 'piece' && packet.piece === last && !['screen-switch', 'screen-full', 'screen-image'].includes(mode)) {
        if (mode === 'screen-reply') await dispatch();
        else if (mode === 'screen-slow') slow = dispatch();
        else delayed = dispatch;
        reply({ pending: true });
        return;
      }
      if (packet.replaceFrame) {
        assert.equal(++replacements, 1);
        assert.equal(packet.replaceFrame, original);
        assert.equal(packet.maxEdge, 1920);
        const pending = dispatch();
        release?.();
        const result = await pending;
        if (slow) assert.equal((await slow).piece, last);
        if (delayed) await assert.rejects(delayed(), /Account refused/);
        assert.equal(result.replacedFrame, original);
        fresh = result.frame;
        reply(result);
        return;
      }
      if (packet.op === 'frame') {
        assert.equal(packet.maxEdge, edge);
        assert.ok(fresh && packet.base === fresh);
        resumed++;
      }
      const result = await dispatch();
      if (packet.op === 'draft') {
        original = result.frame;
        if (mode === 'screen-full') fresh = original;
        if (mode === 'screen-legacy-loss') assert.notEqual(result.replaceable, 1);
      }
      reply(result);
    },
    verify() {
      assert.equal(drafts, 1);
      assert.equal(replacements, ['screen-switch', 'screen-full', 'screen-legacy-loss'].includes(mode) ? 0 : 1);
      assert.equal(resumed, mode === 'screen-full' ? 1 : replacements);
      console.log(mode, { edge, drafts, replacements, resumed });
    },
  };
};
