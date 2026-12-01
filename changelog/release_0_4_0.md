# mtp-web v0.4.0

Adds streaming downloads, folder and rename commands, and Android MTP fixes.

## Library

- Added `getFileStream()`. It reads an object in chunks. The default chunk size
  is 1048576 bytes. Large objects use 64-bit offsets.
- Added `listFolder()`, `createFolder()` and `renameObject()`.
- Added the `writeTimeoutMs`, `uploadSourceTimeoutMs` and `uploadDeadlineMs`
  options.
- Read events over the USB interrupt IN endpoint when the interface has one.
  File commands can then run during an event wait.
- Prefer the standard Still Image and named Android MTP interfaces on a
  composite phone.
- Continue a download after a short partial reply.
- Reject an upload above 4294967283 bytes before the metadata.
- Check the transaction ID and the operation code before you use a reply.
- Bound `clearHalt()` and `releaseInterface()` with the setup timeout.

## Behavior changes

- `readEvent()` keeps the transport healthy after an interrupt timeout.
- `recover()` rejects a command while it runs.
- An upload abort also stops a source wait.

## Browser demo

- Added a **New folder** button and a **Rename** action. Both are disabled on a
  read-only storage.

## Tooling and documentation

- Split the library into modules under `src/`.
- Pin Yarn 4.19.0. Dependency install scripts and telemetry are off.
- `make demo` serves the bundle. `make e2e` and `make manual-test` find the
  device.
- CI runs the dependency audit and the Node.js 18 tests.

## Verification

- `make check` passed with 203 automated tests.

## Install

```bash
npm install mtp-web
```
