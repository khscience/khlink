// SQLite and protobuf decoding are synchronous. Keep one reader and its WAL
// signature cache off the connector event loop for both background and UI use.
const { parentPort } = require('node:worker_threads');
const { readConversationUsage } = require('./antigravity');

parentPort.on('message', ({ id, file, options }) => {
  try {
    parentPort.postMessage({ id, result: readConversationUsage(file, options) });
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.message || error) });
  }
});
