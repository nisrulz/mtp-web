// Keep the macOS Image Capture daemon away from the MTP interface. The daemon
// restarts after each kill, so stop it at a fixed interval while a hardware
// check runs.
import { execFileSync } from 'node:child_process';

const GUARD_INTERVAL_MS = 100;

function stopImageCapture() {
  try {
    execFileSync('pkill', ['-9', '-x', 'ptpcamerad'], { stdio: 'ignore' });
  } catch {
    // pkill exits with status 1 when no process matches.
  }
}

/**
 * Stop ptpcamerad until the returned function runs. No-op on other platforms.
 * @returns {() => void}
 */
export function startPtpcameradGuard() {
  if (process.platform !== 'darwin') {
    return () => {};
  }

  stopImageCapture();
  const timer = setInterval(stopImageCapture, GUARD_INTERVAL_MS);
  timer.unref();

  return () => clearInterval(timer);
}
