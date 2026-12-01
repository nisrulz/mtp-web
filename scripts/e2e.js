// Run the physical-device E2E suite. On macOS, Image Capture claims the MTP
// interface with the ptpcamerad daemon. The daemon restarts after each kill, so
// stop it while the suite runs.
import { execFileSync, spawn } from 'node:child_process';

const GUARD_INTERVAL_MS = 100;

function stopImageCapture() {
  try {
    execFileSync('pkill', ['-9', '-x', 'ptpcamerad'], { stdio: 'ignore' });
  } catch {
    // pkill exits with status 1 when no process matches.
  }
}

const guard =
  process.platform === 'darwin'
    ? setInterval(stopImageCapture, GUARD_INTERVAL_MS)
    : null;
if (guard != null) {
  stopImageCapture();
}

const testProcess = spawn(process.execPath, ['--test', 'e2e/device.test.js'], {
  stdio: 'inherit',
});

const exitCode = await new Promise(resolve => {
  testProcess.once('close', (code, signal) => {
    resolve(signal == null ? code : 1);
  });
});

if (guard != null) {
  clearInterval(guard);
}

process.exitCode = exitCode ?? 1;
