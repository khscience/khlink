const test = require('node:test');
const assert = require('node:assert/strict');
const { defaultClaudeBin } = require('../src/backends/claude-backend');

test('Windows keeps the npm claude.exe', () => {
  const bin = defaultClaudeBin({ platform: 'win32', env: { APPDATA: 'C:/Users/a/AppData/Roaming' }, home: 'C:/Users/a', exists: () => false });
  assert.match(bin, /claude-code.bin.claude\.exe$/);
});

test('a Mac finds claude in the usual folders even with a short PATH', () => {
  const want = '/Users/cz/.local/npm/bin/claude';
  const bin = defaultClaudeBin({ platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, home: '/Users/cz', exists: (p) => p === want });
  assert.equal(bin, want);
});

test('PATH comes first, and with nothing found the bare name is left to the shell lookup', () => {
  assert.equal(defaultClaudeBin({ platform: 'darwin', env: { PATH: '/x/bin' }, home: '/h', exists: (p) => p === '/x/bin/claude' }), '/x/bin/claude');
  assert.equal(defaultClaudeBin({ platform: 'linux', env: { PATH: '' }, home: '/h', exists: () => false }), 'claude');
});
