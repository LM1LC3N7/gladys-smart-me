# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- smart-me electricity meters through the official smart-me cloud API (HTTP
  Basic, one `GET /Devices` per read): power, a consumption index fed to the
  energy monitoring and guarded (never 0, jumps and drops held, a jump
  accepted in two clicks), tariff and export registers, power and voltage per
  phase. Read-only.
- Fresh values only: dated by smart-me, measured on its clock; the same date
  is never sent twice.
- Pace kept across restarts, pauses on 429/5xx, refused credentials stopped
  (two 8-bit tags in `/data`), `/data` read without blocking and never
  overwritten when unreadable.
