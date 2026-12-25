'use strict';

// Opening a file that was just appended to can take seconds on Windows: the
// virus scanner reads it first, again after every write. A synchronous open
// holds up the whole connector for that long, and one pass over a conversation
// log used to open it three to five times. holdFile() opens it once on the
// thread pool; the synchronous readers of the same pass reuse that descriptor.
const fs = require('node:fs');

// A pass can go on to upload for minutes. Later reads open the file again, so
// a log that was replaced in the meantime is never read through an old handle.
const HOLD_MS = 15_000;
const held = new Map(); // file -> { handle, users, until }

async function holdFile(file) {
  let entry = held.get(file);
  if (!entry || Date.now() >= entry.until) {
    let handle;
    try { handle = await fs.promises.open(file, 'r'); } catch { return () => {}; }
    entry = { handle, users: 0, until: Date.now() + HOLD_MS };
    held.set(file, entry);
  }
  entry.users += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.users -= 1;
    if (entry.users) return;
    if (held.get(file) === entry) held.delete(file);
    entry.handle.close().catch(() => {});
  };
}

/** A descriptor for synchronous reads. Always pass it to closeHeld() afterwards. */
function openHeld(file) {
  const entry = held.get(file);
  return entry && Date.now() < entry.until ? entry.handle.fd : fs.openSync(file, 'r');
}

function closeHeld(fd) {
  for (const entry of held.values()) if (entry.handle.fd === fd) return;
  fs.closeSync(fd);
}

module.exports = { holdFile, openHeld, closeHeld };
