# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.4] - 2026-12-09

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded pong replies; dependency of the integration SDK).

## [0.1.3] - 2026-12-09

### Changed

- Cover: the official logo of smart-me (with its trademark notice)

## [0.1.2] - 2026-12-05

### Changed

- Trademark notice for smart-me and its logo (README, docs, third-party notices)

## [0.1.1] - 2026-12-04

### Added

- smart-me electricity meters through the official smart-me cloud API (HTTP
  Basic, one `GET /Devices` per read): power, a consumption index fed to the
  energy monitoring and guarded (never 0, jumps and drops held, a jump
  accepted in two clicks), tariff and export registers, power and voltage per
  phase. Read-only.
- Fresh values only: dated by smart-me, measured on its clock; a date not
  after the last one seen (kept in `/data`) is never sent again, restarts
  included; without a readable date or the `Date` header of smart-me, no
  power nor voltage is sent (age unknown).
- The register of the consumption index (import or total) is chosen once and
  kept in `/data` with its guard: never mixed after a restart or new
  credentials; a read without it sends no index.
- Pace kept across restarts, pauses on 429/5xx, refused credentials stopped
  (two 8-bit tags in `/data`), `/data` read without blocking and never
  overwritten when unreadable.

[Unreleased]: https://github.com/LM1LC3N7/gladys-smart-me/compare/v0.1.4...HEAD
[0.1.4]: https://github.com/LM1LC3N7/gladys-smart-me/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/LM1LC3N7/gladys-smart-me/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-smart-me/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-smart-me/releases/tag/v0.1.1
