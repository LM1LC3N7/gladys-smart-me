# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.

It reads the electricity meters of a **smart-me account** (Switzerland)
through the official API `https://api.smart-me.com` (OpenAPI description at
`/swagger/v1/swagger.json`), with HTTP Basic. Unofficial: not affiliated with
smart-me. **Read-only**: never `onSetValue`; GETs only, one route
(`GET /Devices`). Sibling: `gladys-inexogy` (structure), with the index guard
of `gladys-p1-monitor`.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner
npm run audit                             # npm audit --omit=dev
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run cover                             # cover.png, 800 x 534, plain Node
npm run mutants                           # scripts/mutants.json, one at a time
```

## Architecture

```
index.js                 SDK wiring only: handlers registered before connect()
src/app.js               SmartMeApp: pace, reads, devices, index guards, pauses, refusal, /data, buttons
src/smartme/client.js    the only network access (HTTP Basic GET /Devices, bounded, Date of the cloud)
src/smartme/model.js     the answer -> our values (pure): devices, units, capabilities
src/devices.js           the Gladys devices and their states (pure)
src/guard.js             plausibility of an energy index (gladys-p1-monitor)
src/config.js            the form, normalized
src/store.js             /data: async load (ok / unreadable), saves in a queue, tags, salted keys
src/i18n.js              every runtime text, { en, fr }
src/constants.js         keys and limits (keys are forever)
scripts/cover.mjs        the cover, plain Node
scripts/mutants.mjs      mutation check of the guards
```

## Rules (do not break)

- External ids are forever: `meter:<uuid>` (the smart-me device id, lower
  case); feature keys in `src/devices.js`. A device without a usable id gets
  no Gladys device (counted in the status).
- `consumption_index` is the ONLY energy-sensor / index feature: the import
  register (else `counterReading`) through `IndexGuard`; the register
  (`source`) is decided at the first value of the feature and kept in /data
  with its guard, never decided again (a read without it sends no index). Never a sum of the
  tariffs, never the export, never `publishEnergyConsumption`. Tariffs and
  export are plain sensors that never go down.
- Never two reads less than an interval apart (the attempt is written in
  /data BEFORE the read); 429 and 5xx pause (1 min to 6 h, in /data);
  401/403 is a final refusal (session in memory, two 8-bit tags in /data,
  erased at the first success); other credentials saved are always tried
  (the same ones saved again stay refused; the test button gives one try).
- /data unreadable is not empty: never written, no index sent; read again
  every 10 s, one read at a time, never awaited beyond 2 s.
- A late answer of a former account publishes nothing and sets no status
  (`gone()` after every await).
- Values aged on the clock of smart-me (`Date` header vs `valueDate`); a
  `valueDate` not after the last one seen (kept in /data, salted key) is
  never published; age unknown (no readable `valueDate`, no `Date` header):
  no live value.
- Never log or keep the password, the user name, a serial number or a device
  id in /data, nor a text of the cloud. The password field is "kept by Gladys
  in its database, never shown again" (a test checks the words).
- Core units only; a device republished keeps every feature of its created
  device; at most 280 states a minute, indexes first.
- No version written by hand in `src/` or the tests: read `package.json`.
- Files in UTF-8 without BOM, no control byte (`test/encoding.test.js`).

## Releases

Version 0.1.0 was set by hand (package.json, package-lock.json, manifest,
docker_image); the Release workflow bumps them together and rolls
`CHANGELOG.md`. Describe every change under `## [Unreleased]`.
