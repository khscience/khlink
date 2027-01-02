'use strict';

// Optional check with the v0.3.1 and v0.3.2 Windows clients. Use only its fake desktop,
// a private loopback endpoint and a fresh empty profile. No real agent or model.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const os = require('node:os');

module.exports = async function nativeFixture(file, spoken, { WebSocketServer }, resultCase, hold = false) {
  const exe = path.resolve(file);
  assert.equal(process.platform, 'win32');
  assert.equal(path.basename(exe), 'freefall-windows.exe');
  const hash = createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
  assert.ok([
    '3458d0af11698464f95e14d459d7c37dade6fc338b10203a46fd85ce105444d9', // 0.3.1
    '5308cdafce85d15c7cdef486bf3134d7ef2f769bc09b1e47ae3832f1e3cad79a', // 0.3.2
  ].includes(hash), 'Unexpected Freefall test client');
  // freefall-offline.py supplies the bundled brain in an isolated temporary
  // profile. In all other modes this fixture owns the loopback endpoint.
  let server;
  if (resultCase) {
    const script = path.join(os.tmpdir(), 'results.txt');
    assert.equal(process.env.FREEFALL_FAKE_SCRIPT_FILE, script);
    assert.equal(process.env.FREEFALL_MAX_TURNS, '6');
    fs.writeFileSync(script, resultCase.script + '\n', 'utf8');
  } else {
    server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/v1/session' });
    await once(server, 'listening');
  }
  const port = server ? server.address().port : 28769;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-voice-'));
  let child, closed, matched = 0, posted = 0, exit, draft;
  let acknowledge;
  const received = new Promise(resolve => { acknowledge = resolve; });
  server?.on('connection', ws => {
    let n = 0;
    const reply = (type, data) => ws.send(JSON.stringify({
      type, id: 'evt_' + (++n).toString().padStart(16, '0'), session: 's_1', ts: n, data,
    }));
    ws.on('message', (raw, binary) => {
      if (binary) return;
      const event = JSON.parse(raw);
      if (event.type === 'session.create') reply('session.created', { session: 's_1', brain: 'fixture' });
      if (event.type !== 'input.text.append') return;
      posted++;
      if (event.data.text === draft) matched++;
      if (hold) return acknowledge();
      for (const text of spoken) reply('say', { text });
      reply('task.updated', { task_id: 1, title: 'fixture', state: 'done' });
    });
  });
  return {
    received,
    run(grant, text) {
      assert.equal(grant.mode, 'dry-run');
      assert.equal(child, undefined);
      draft = text;
      const env = { USERPROFILE: home, HOME: home, TEMP: home, TMP: home, LOCALAPPDATA: home, APPDATA: home };
      for (const k of ['SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'OS', 'PROCESSOR_ARCHITECTURE']) env[k] = process.env[k];
      child = spawn(exe, ['--fake', '--brain', 'ws://127.0.0.1:' + port + '/v1/session',
        '--mode', 'dry-run', '--private', 'Fixture', '--seconds', hold ? '15' : '4', '--text', text],
      { env, cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: hold ? 20000 : 9000 });
      closed = new Promise(resolve => child.once('close', code => { exit = code; resolve(); }));
      return child;
    },
    verify() {
      if (hold) {
        assert.ok(child.killed);
        return assert.deepEqual([posted, matched], [1, 1]);
      }
      if (resultCase) return assert.equal(exit, resultCase.code);
      console.log('native client', { exit, posted, matched });
      assert.deepEqual([exit, posted, matched], [0, 1, 1]);
    },
    async close() {
      for (const ws of server?.clients ?? []) ws.terminate();
      server?.close();
      // A failed assertion can leave the client's cwd locked until OS exit.
      if (child && child.exitCode == null && child.signalCode == null) child.kill();
      await closed;
      if (!fs.readdirSync(home).length) fs.rmdirSync(home);
    },
  };
};
