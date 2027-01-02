'use strict';

// Isolated test harness. No window access, real account, microphone or cloud.
// Launch against a local fake:demo brain. This is never part of the connector.
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const assert = require('node:assert/strict');
const { AccountSkydive } = require('../../src/skydive-account');
const { FreefallSession } = require('../../src/freefall');
const path = require('node:path');

async function main() {
  const [exe, which] = process.argv.slice(2);
  assert.ok(path.isAbsolute(exe) && path.basename(exe) === 'freefall-windows.exe');
  assert.ok(['phone', 'reply', 'literal', 'speech', 'continuous', 'speech-gap', 'local', 'refusal', 'background'].includes(which));
  const mode = ['refusal', 'background', 'literal'].includes(which) ? 'background' : 'dry-run';
  const app = which === 'literal' ? 'KhLinkTest2609' : 'notepad';
  const simulateGap = which === 'speech-gap';
  const phrases = simulateGap ? 3 : which === 'continuous' ? 2 : which === 'speech' ? 1 : 0;
  let transcripts = 0;
  let instruction = which === 'reply' ? '滚动前先问我方向' :
    which === 'literal' ? 'type "28"' : which === 'background' ? 'select the first color tile in this sample' : 'scroll down';
  let runs = 0;
  let result = '';
  const socket = {};
  const share = new AccountSkydive({
    platform: 'win32',
    start: () => ({
      async read() { return { state: 'sharing', allowed: ['draft'], jpeg: 'ZmFrZQ==', status: 'unknown' }; },
      close() {},
    }),
  });
  share.share.freefall = () => new FreefallSession({
      read: async () => ({ exe, app, mode, whisper: phrases > 0, replies: which === 'reply' }),
      run(grant, text) {
        assert.equal(++runs, 1);
        assert.equal(text, instruction);
        return spawn(grant.exe, ['--fake', '--brain', 'ws://127.0.0.1:28769/v1/session',
          '--mode', grant.mode, '--private', grant.app, '--seconds', '60', '--text', text],
        { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
  async function exchange(packet, payload) {
    assert.ok(['begin', 'frame', 'freefall', 'end'].includes(packet.op) ||
      (phrases && packet.op === 'freefallDictate'));
    if (packet.op === 'freefall') assert.equal(packet.text, instruction);
    let response;
    if (payload) {
      assert.equal(payload.action, 'skydive.preview');
      await share.receive({ socket, pc: 'test-pc', accountId: 'loopback', serverUrl: 'http://127.0.0.1',
        frame: { sourceDeviceId: 'test-phone', targetDeviceId: 'test-pc', sequence: 0, kind: 'file.command' },
        payload, reply: r => { response = r; } });
      assert.equal(response?.ok, true);
    }
    const reply = payload ? response.result : await share.share.handle(packet, 'a'.repeat(64));
    if (packet.op === 'freefallDictate') {
      assert.ok(++transcripts <= phrases);
      assert.equal(runs, 0);
      assert.equal(packet.n, transcripts);
      if (simulateGap && transcripts === 2) {
        assert.equal(reply.error, 'empty');
        assert.equal(reply.text, undefined);
        console.log('noise ignored, no task yet');
        return response || reply;
      }
      assert.match(reply.text, transcripts === 1 ? /向下/ : /打开|打開/);
      instruction = transcripts === 1 ? reply.text : instruction + reply.text;
      console.log('local dictation accepted, no task yet');
    }
    if (reply.freefall && reply.freefall.state !== result) {
      result = reply.freefall.state;
      if (result === 'planned' && which === 'reply') assert.equal(reply.freefall.lastReply, '下一步往哪里滚动？');
      console.log(which, result, runs);
    }
    if (packet.op === 'end') {
      assert.equal(runs, 1);
      assert.equal(transcripts, phrases);
      assert.equal(result, which === 'refusal' ? 'failed' : mode === 'background' ? 'finished' : 'planned');
      console.log(which, 'closed');
    }
    return response || reply;
  }
  if (!['phone', 'literal', 'reply'].includes(which) && !phrases) {
    let v = await exchange({ op: 'begin', preview: 2, freefall: 1, attempt: 1 });
    let seq = 1;
    v = await exchange({ op: 'freefall', frame: v.frame, lease: v.lease, freefallToken: v.freefall.token, seq, text: instruction });
    while (result === 'running') {
      await new Promise(resolve => setTimeout(resolve, 200));
      v = await exchange({ op: 'frame', lease: v.lease, seq: ++seq });
    }
    return exchange({ op: 'end', lease: v.lease });
  }
  const server = createServer(socket => {
    socket.setTimeout(phrases ? 21000 : 4000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    let data = '';
    socket.on('data', async chunk => {
      data += chunk;
      if (data.length > (phrases ? 125000 : 4096)) return socket.destroy();
      if (!data.includes('\n')) return;
      socket.pause();
      try {
        const payload = JSON.parse(data);
        const reply = await exchange(payload.args, payload);
        socket.end(JSON.stringify(reply) + '\n');
        if (reply.result.state === 'closed') server.close();
      } catch (e) {
        socket.destroy();
        share.close();
        server.close();
        process.exitCode = 1;
        console.error(e.message);
      }
    });
  });
  server.listen(38761, '127.0.0.1');
  setTimeout(() => { share.close(); server.close(); process.exitCode = 1; }, 90000).unref();
}

if (require.main === module && process.argv[2]) main().catch(e => { console.error(e); process.exitCode = 1; });
