# Development

## Project layout

```text
src/mtp.js                         public library exports
src/mtp-session.js                 MTP session, command queue and direct USB I/O
src/node.js                        Node.js entry that installs the usb shim
src/mtp.d.ts                       hand-written TypeScript declarations
src/usb.d.ts                       type shim for the usb package
src/protocol/binary.js             byte views, MTP strings and integer lists
src/protocol/codes.js              operation, response, event and property codes
src/protocol/containers.js         container headers and packets
src/protocol/datasets.js           device, storage and object information
src/protocol/properties.js         property values, descriptors and lists
src/protocol/response-error.js     error for a non-OK MTP response
src/internal/timeouts.js           timers, upload deadlines and abort errors
src/transport/usb-interfaces.js    USB device detection, configuration and interface selection
src/transport/interrupt-events.js  pending interrupt reads and event waits
src/transport/receive-buffer.js    USB input bytes across container boundaries
src/transfers/data-out.js          outbound data headers and payload chunks
src/transfers/upload.js            upload metadata, data and handle lookup
test/mtp.test.js                   unit tests with a fake USB device
test/usb.test.js                   dependency contract tests for usb
test/browser.test.js               browser entry and Vite build tests
test/detect-device.test.js         MTP device detection tests
test/types/consumer.ts             TypeScript consumer fixture
e2e/device.test.js                 physical-device WebUSB tests with Puppeteer
e2e/fixture.html                   test page for the E2E suite
e2e/server.js                      local HTTP server for the E2E page
e2e/detect-device.js               finds the connected MTP device for the E2E suite
scripts/manual-test.js             hardware smoke test
scripts/macos-ptp.js               macOS Image Capture guard for hardware checks
scripts/e2e.js                     E2E runner with the macOS USB guard
scripts/build-demo.js              builds the standalone demo bundle
scripts/serve-demo.js              serves the built demo and opens the browser
scripts/release.sh                 releases a version and publishes it
_site/index.html                   browser demo page
_site/script.js                    browser demo source logic
_site/demo.js                      generated standalone demo bundle
_site/style.css                    browser demo styles
_site/img/logo.svg                 generated demo logo
img/logo.svg                       project logo and favicon source
docs/                              user and maintainer guides
Makefile                           developer commands
tsconfig.json                      JavaScript type-check options
tsconfig.types.json                TypeScript fixture options
```

Add protocol codes and data codecs in `src/protocol/`. Find USB interface
selection and receive state in `src/transport/`. Find outbound framing and the
upload workflow in `src/transfers/`. Keep direct USB I/O, session state and
command sequencing in `src/mtp-session.js`. Export public helpers from
`src/mtp.js`.

## Setup

```bash
make install
```

Node.js 18 or newer is necessary for the library. `usb` 3 installs prebuilt
binaries. The developer tools need Node.js 22.12 or newer. The repository pins
Yarn 4.19.0 and Corepack 0.34.7. The Makefile runs both pinned versions.
Yarn telemetry is disabled for this repository.

Run `make help` to list the main developer targets.
Run `make update` to update `package.json` and `yarn.lock` to the latest
dependency releases. Run `make check` and `make audit` after an update.

## Checks

```bash
make check
```

`make check` checks formatting, lint, JavaScript types, TypeScript declarations,
the demo bundle and the unit tests.

The unit tests include a Vite browser build. Vite must be installed. The build
imports `mtp-web` and confirms that the browser entry does not resolve `usb`.

Run `make fix` to format the files and apply automatic lint fixes.

Run `make audit` to check the dependencies for moderate or higher
vulnerabilities. It needs network access. CI runs this check on pushes to
`master` and on pull requests.

The unit tests run on `node:test` and need no hardware. A fake device replays
MTP containers. The tests cover the reader, the writer, the transaction checks
and the error paths. They cover stalled `clearHalt()` and `releaseInterface()`
cleanup calls. The tests compare each upload byte with the recorded transfers.
`test/usb.test.js` checks the `usb` 3 WebUSB contract. Run the hardware smoke
test after you change the `usb` version.

## Physical-device E2E suite

```bash
make e2e
```

The suite starts Chrome, opens the WebUSB device picker, selects the first MTP
device and drives the E2E fixture page. It needs these conditions:

- Connect the device with a data cable.
- Unlock the device.
- Set the USB mode to **File Transfer / MTP**.
- Close Android File Transfer, OpenMTP, Smart Switch and `adb`.

On macOS, the Image Capture daemon (`ptpcamerad`) claims the MTP interface.
The daemon starts again within 2 seconds after a kill. The `e2e` target stops
the daemon every 100 milliseconds while the suite runs. Do not run the suite
with `node --test` on macOS. Use `make e2e`.

The suite creates files with the `mtp-web-e2e-` prefix. It deletes only the
files that it created. It does not delete other objects.

A read-only storage skips the upload and delete tests. Unlock the phone to run
them. Set `E2E_REQUIRE_WRITE=1` to fail when the storage is read-only.

The suite detects the first MTP device with a Still Image or Android vendor
interface. Use these environment variables to change the target:

| Variable                   | Default  | Purpose                                           |
| -------------------------- | -------- | ------------------------------------------------- |
| `E2E_VENDOR_ID`            | detected | USB vendor ID in hexadecimal.                     |
| `E2E_PRODUCT_ID`           | detected | USB product ID in hexadecimal.                    |
| `E2E_DEVICE_NAME`          | detected | Case-insensitive part of the product name.        |
| `E2E_REQUIRE_WRITE`        | `0`      | Fail when the storage is read-only.               |
| `E2E_HEADLESS`             | `0`      | Run Chrome without a window. The picker can fail. |
| `E2E_TIMEOUT_MS`           | 30000    | Device prompt timeout in milliseconds.            |
| `E2E_OPERATION_TIMEOUT_MS` | 120000   | Total test timeout in milliseconds.               |

The suite writes a screenshot to `e2e/artifacts/` when a test fails.

## Hardware smoke test

```bash
make manual-test
```

The script finds the first MTP device with a Still Image or Android vendor
interface. It reads the newest file at or below 32 MiB and writes the file to
the current directory. It imports the Node entry through the `mtp-web` package
name. On macOS, the target stops the Image Capture daemon while the script runs.

Use these environment variables to change the target:

| Variable             | Default  | Purpose                              |
| -------------------- | -------- | ------------------------------------ |
| `MTP_VENDOR_ID`      | none     | USB vendor ID in hexadecimal.        |
| `MTP_PRODUCT_ID`     | none     | USB product ID in hexadecimal.       |
| `MTP_FILE_EXTENSION` | none     | File suffix to read, such as `.ibf`. |
| `MTP_MAX_BYTES`      | 33554432 | Largest file to read, in bytes.      |

The size limit prevents a large video from filling memory. Raise
`MTP_MAX_BYTES` to read a larger file.

## Standalone demo

```bash
make demo
```

The command uses Vite to bundle `_site/script.js` and the browser library into
`_site/demo.js`. Then it serves `_site` with a Python HTTP server and opens the
default browser. Press Ctrl+C to stop the server.

`DEMO_PORT` sets the port. The default is a free port. `DEMO_NO_OPEN=1` stops
the browser launch. Python 3 must be installed.

When the shell is not interactive, the command only builds. CI uses this path.

The page loads `demo.js` as a classic script. It has no module imports.

Run `make check` to confirm that `_site/demo.js` is current. Run
`make demo` after a change to the library or the demo logic. The `_site/`
directory is the demo source and the GitHub Pages output.

CI runs the library and `usb` unit tests on Node.js 18. This checks the minimum
Node.js version in `package.json`. The full checks run on Node.js 24.

GitHub Pages does not need a server or a build at request time. The workflow
runs `make demo` before it uploads the static files.

## GitHub Pages demo

The `Pages` workflow publishes the demo on each push to `master`. The workflow
runs `make demo` and uploads `_site`. The published URL is
`https://nisrulz.github.io/mtp-web/`.

Set **Settings > Pages > Build and deployment > Source** to **GitHub Actions**
for the first run. The workflow asks GitHub to enable Pages when the token has
permission.

## Publishing

Bump `version` in a pull request. Merge the pull request into the default
branch. Then create the tag from that merged commit.

The release script does these steps:

1. It switches to the default branch and updates it.
2. It verifies that `package.json` on the default branch has the requested
   version.
3. It runs `make check`.
4. It verifies that the local default branch matches the remote branch.
5. It tags the current commit.
6. It pushes the tag to GitHub.
7. It creates the GitHub release from
   `changelog/release_<major>_<minor>_<patch>.md`.
8. It publishes the package to npm.

```bash
make release-dry-run VERSION=0.2.0
make release VERSION=0.2.0
```

The version must equal the version in `package.json` on the default branch. The
script does not bump the version. `make release` and `make release-dry-run` use
the version in `package.json` when you omit `VERSION`. The working tree must
have no changes. The `npm` account must be authenticated. The `gh` CLI must be
installed and authenticated. The release notes file must exist before the
release. The script stops when a check fails, when the tag exists, when the
release notes file is missing, when the version is not yet merged, when the
version is already published, or when the GitHub release cannot be created.

A dry run does not run the checks. It does not change the repository. It does
not create a GitHub release. It does not publish the package.

The published tarball contains `src/`, `README.md`, `LICENSE` and `NOTICE`. The
`files` field in `package.json` controls the list. Keep `LICENSE` and `NOTICE`
in the list. BSD-2-Clause requires the notice in binary distributions.

Run `make pack` to inspect the tarball before a release.
