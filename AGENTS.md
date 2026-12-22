# AGENTS.md

Rules for coding agents. This repository is a small ESM library. Keep each
change small. Use test-driven development.

## Project

`mtp-web` speaks MTP over WebUSB in Chromium browsers and over `usb` 3 in
Node.js 18+ and Electron. It reads, uploads and deletes objects. The package
ships native ESM JavaScript. The standalone demo uses Vite. The runtime
dependency is `usb` 3. The development tools include ESLint, Prettier,
TypeScript, Puppeteer and the Node.js type definitions. Ask before you add a
runtime dependency. Do not add analytics, telemetry or tracking code.

## Code map

| Path                          | Owns                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------- |
| `src/mtp.js`                  | Public exports for the browser and Node.js entries                                          |
| `src/mtp-session.js`          | MTP session, command queue and direct USB I/O                                               |
| `src/protocol/`               | Protocol codes, container framing, strings, lists, information datasets and property codecs |
| `src/transport/`              | USB device detection, interface selection, receive buffer and interrupt event reads         |
| `src/transfers/`              | Outbound data containers, chunking and the upload workflow                                  |
| `src/internal/timeouts.js`    | Timers, upload deadlines and abort errors                                                   |
| `test/mtp.test.js`            | Unit tests. `FakeDevice` replays containers and records writes                              |
| `test/usb.test.js`            | Dependency contract tests for the `usb` package                                             |
| `e2e/device.test.js`          | Physical-device WebUSB suite. Puppeteer drives the browser and the real device              |
| `e2e/fixture.html`            | Test page for the E2E suite                                                                 |
| `e2e/server.js`               | Local HTTP server for the E2E page                                                          |
| `e2e/detect-device.js`        | Finds the connected MTP device for the E2E suite                                            |
| `scripts/manual-test.js`      | Hardware smoke test                                                                         |
| `scripts/macos-ptp.js`        | Stops the macOS Image Capture daemon during hardware checks                                 |
| `scripts/e2e.js`              | Runs the E2E suite and stops the macOS Image Capture daemon                                 |
| `scripts/build-demo.js`       | Builds the standalone demo bundle                                                           |
| `scripts/serve-demo.js`       | Serves the built demo and opens the default browser                                         |
| `_site/index.html`            | Browser demo: connect, list, create folder, rename, download, upload, delete                |
| `_site/script.js`             | Browser demo source logic                                                                   |
| `_site/demo.js`               | Generated standalone browser bundle                                                         |
| `_site/style.css`             | Browser demo styles                                                                         |
| `_site/img/logo.svg`          | Generated demo logo                                                                         |
| `Makefile`                    | Developer command surface                                                                   |
| `.github/workflows/ci.yml`    | CI checks                                                                                   |
| `.github/workflows/pages.yml` | GitHub Pages deployment                                                                     |
| `eslint.config.js`            | ESLint rules                                                                                |
| `.prettierrc.json`            | Prettier options                                                                            |
| `tsconfig.json`               | TypeScript `checkJs` options                                                                |
| `docs/api.md`                 | Public API reference                                                                        |
| `docs/usage.md`               | Browser, Node.js and Electron use                                                           |
| `docs/troubleshooting.md`     | Device, storage and protocol failures                                                       |
| `docs/development.md`         | Layout, tests, demo and publish steps                                                       |
| `README.md`                   | User overview and quick starts                                                              |
| `package.json`                | Name, version, `files`, `main`, `engines` and the test script                               |
| `img/logo.svg`                | Project logo and favicon source                                                             |

Inside `src/mtp-session.js`:

- `_execute()`: queues one command. `_executeDirect()` runs the command, data and
  response phases and checks the transaction ID.
- `write()`: sends bytes to USB. `src/transfers/data-out.js` frames and chunks
  outbound data before it calls `write()`.
- `read()` and `readData()`: queue low-level reads. `_readDirect()` assembles
  inbound containers. `_readResponse()` and `_readDataPhase()` share
  `_readNonEventContainer()` to enforce the event limit.

Inside `src/protocol/`:

- `containers.js`: `buildContainerPacket()` and `parseContainerPacket()`.
- `binary.js`: `normalizeBytes()`, integer validation, MTP strings and lists.
- `codes.js`: operation, response, event and property codes.
- `datasets.js` and `properties.js`: pure encoders and decoders.

## Workflow

1. **Map.** Read the owning functions above, the related test and the owning
   docs page. Do not copy logic that already exists.

2. **Reuse.** Send every command through `_execute()` with its phase flags.
   Reuse the existing encode and decode helpers and `normalizeBytes`. Export a
   new pure helper only when a test needs it. Keep the `isBrowser` split for
   browser and Node paths.

3. **Simplify.** Select readable code over comments. Extract nested logic into a
   named function and do not explain it with a comment. Use an options object in
   place of more than 4 positional arguments. Do not add indirection for a
   single caller.

4. **Protect.** Do not weaken these checks: operation queue, container length
   limit, event-block cap, transfer deadline, setup and write timeouts,
   transport health, transaction ID match, non-OK responses, ADB exclusion, MTP
   string count clamp, phase order, write chunking, packet-size alignment,
   zero-length packets, partial-write resume, upload response scaling and the
   read timeout. A broken or hostile device must cause an error. It must not
   hang and must not desynchronize the stream. Add a hostile-input test when
   parsing or a limit changes: short header, impossible length, wrong
   transaction ID, count larger than the payload.

5. **Test first.** Use red, green, refactor. Write the failing test, run
   `make _test`, implement until the test passes, then refactor. For writes, check
   the bytes on the wire. Hardware checks are manual (`make manual-test` and
   `make e2e`). Still cover the logic at the fake-device seam.

6. **Document.** Update the owning `docs/` page and the `docs/api.md` table.
   Change `README.md` only for user-facing behaviour. Do not add ADRs or extra
   design notes.

7. **Check.** Run `make check` before each commit. Fix every failure.

## Language

Write all documentation in ASD-STE100 Simplified Technical English.

- Write one instruction or one fact in each sentence. Keep sentences short.
- Use the active voice and the present tense. Use the imperative for
  instructions.
- Do not use contractions.
- Write a number as a numeral.
- Keep technical details exact: identifiers, code, hex values, sizes, timeouts,
  paths and limits.
- Do not remove a condition or a step to make a sentence shorter.

## Ask before you change

- The public API: method names, arguments, return types, events and exports.
- `package.json`: name, version, `files`, `main` and `engines`. Keep `LICENSE`
  and `NOTICE` in the published tarball.
- MTP wire behaviour: container layout, transaction IDs, phase order and upload
  bytes.
- Validation rules, errors and timeouts.
- The Node floor and the browser matrix.

## Commands

```bash
make install
make update                # update all dependencies
make check                 # formatting, lint, types, demo bundle and tests
make audit                 # dependency vulnerability check
make fix                   # format files and apply automatic lint fixes
make demo                  # build the browser demo
make e2e                   # physical-device WebUSB suite
make manual-test           # hardware smoke test
make release-dry-run VERSION=0.5.0
make release VERSION=0.5.0
```

Use the Makefile for every repository command. Do not add parallel npm scripts.

## Conventions

- Use conventional commit types and an imperative subject with no trailing
  period. Make one commit for each logical change.
- Use `const` and arrow functions. Add JSDoc to exports.
- A comment explains why. A comment does not explain what the code does.
