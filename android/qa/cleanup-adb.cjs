'use strict';

const { setTimeout: delay } = require('node:timers/promises');

// A push can fail before creating its file, or ADB can lose a successful
// deletion reply. Retry the exact probe files only. Never remove a tree.
async function cleanupProbe(adb, folder, names, wait = delay) {
  if (!/^\/data\/local\/tmp\/khlink-(direct|voice)-[0-9a-f-]{36}$/.test(folder) ||
      !names.length || names.some(name => !/^[\w-]+\.[\w-]+$/.test(name)))
    throw Error('Unexpected ADB probe path');
  const files = names.map(name => folder + '/' + name);
  for (let attempt = 0; ; attempt++) {
    try {
      adb('shell', 'rm', '-f', ...files);
      adb('shell', 'if [ -d ' + folder + ' ]; then rmdir ' + folder + '; fi');
      return;
    } catch (error) {
      if (attempt >= 2) throw error;
      await wait(1000 * (attempt + 1));
    }
  }
}

module.exports = { cleanupProbe };
