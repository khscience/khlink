'use strict';

const { ChildProcess, execFile, execFileSync } = require('node:child_process');

/**
 * Safely terminate a spawned child process and, on Windows, its descendant
 * tree. Never invokes taskkill on a mock object, an already-exited child, an
 * invalid PID, or the current process itself.
 */
function killChildTree(child, { sync = false, signal = 'SIGTERM' } = {}) {
  if (!child) return false;
  const pid = Number(child.pid);
  const isRealAliveChild =
    child instanceof ChildProcess
    && child.exitCode === null
    && Number.isInteger(pid)
    && pid > 0
    && pid !== process.pid;

  if (process.platform === 'win32' && isRealAliveChild) {
    try {
      if (sync) {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 5_000,
          stdio: 'ignore',
        });
      } else {
        const killer = execFile('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 5_000,
        }, () => {});
        killer.unref?.();
      }
      return true;
    } catch {
      // Fall back to child.kill() if taskkill is unavailable or the process exited.
    }
  }
  try {
    child.kill?.(signal);
    return true;
  } catch {
    return false;
  }
}

module.exports = { killChildTree };
