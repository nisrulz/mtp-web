// Run the physical-device E2E suite. On macOS, the guard stops the Image
// Capture daemon because it claims the MTP interface.
import { spawn } from 'node:child_process';

import { startPtpcameradGuard } from './macos-ptp.js';

const stopGuard = startPtpcameradGuard();
const testProcess = spawn(process.execPath, ['--test', 'e2e/device.test.js'], {
  stdio: 'inherit',
});

const exitCode = await new Promise(resolve => {
  testProcess.once('close', (code, signal) => {
    resolve(signal == null ? code : 1);
  });
});

stopGuard();
process.exitCode = exitCode ?? 1;
