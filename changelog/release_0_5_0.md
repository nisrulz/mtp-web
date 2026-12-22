# mtp-web v0.5.0

Hardens uploads for large files and improves device detection and demo behavior.

## Breaking changes

- `uploadFile()` now sends 16 KiB OUT chunks by default. The library aligns
  each chunk to the endpoint packet size. Pass `writeChunkSize: 512` to keep the
  old transfer size.
- Zero-length packets are now enabled by default (`sendZeroLengthPacket: true`).
  Pass `sendZeroLengthPacket: false` to disable them.
- `read()` and `readData()` now wait in the command queue. They no longer run
  during another command.

## Library

- Fixed uploads on USB 3 endpoints. The library aligns data transfers to the
  endpoint packet size and uses 16 KiB chunks by default.
- Coalesced streaming upload chunks into full USB transfers.
- Stopped streaming uploads after the declared `size` bytes. The library closes
  the source iterator at that point.
- Enabled zero-length packets by default. This fixes uploads that end on a
  packet boundary.
- Scaled the upload response wait after the last byte. The wait is
  `readTimeoutMs` plus 1 second per 4 MiB, with at least `transferDeadlineMs`
  and bounded by `uploadDeadlineMs`.
- Kept the transport healthy when the upload deadline expires before
  `SendObject` starts.
- Cleared the OUT halt after a stalled zero-length packet.
- Logged `onProgress` callback errors and continued the upload.
- Validated `onProgress` and `signal` before the upload sends commands.
- Kept retried upload names within the 254-character MTP string limit.
- Rejected inherited property names such as `toString` as log levels.
- Queued `read()` and `readData()` with the MTP command queue.

## Browser demo

- Streamed selected files with `file.stream()` and `file.size` during upload.
- Throttled upload progress updates.
- Ignored stale folder load results and errors after a folder change or
  disconnect.
- Delayed download URL revocation to avoid cancelled downloads.
- Used `OBJECT_FORMAT.ASSOCIATION` for folder actions.
- Rebuilt `_site/demo.js`.

## Tooling and documentation

- Updated `node-gyp` and `tar` in `yarn.lock` to clear the audit failure.
- Removed the weekly CI schedule. CI now runs on pushes to `master` and pull
  requests.
- Added Android vendor MTP interface detection to `scripts/manual-test.js` and
  `e2e/detect-device.js`.
- Included `test/detect-device.test.js` in the `npm test` script.
- Returned failure exit codes from `scripts/manual-test.js` and
  `scripts/serve-demo.js`.
- Updated the guides for current upload behavior, limits and troubleshooting.
- Added chaos and fault-injection tests for packet alignment, zero-length
  packets, streaming source failures, partial USB writes, mid-upload stalls,
  response errors and queued reads.
- Expanded device-detection tests for Still Image, Android vendor MTP, ADB and
  missing-configuration cases.

## Verification

- `make check` passed with 244 automated tests.
- `make audit` passed with no audit suggestions.
- `make pack` listed the 21-file tarball for version 0.5.0.
- Physical-device E2E and hardware smoke tests were not run for this release.

## Install

```bash
npm install mtp-web
```
