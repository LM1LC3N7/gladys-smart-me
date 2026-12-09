# TODO

## Before announcing

- [ ] Test on a real Gladys 5.3+ with a real smart-me account (a three-phase
      meter, ideally two-way, and a plug meter): test button, device
      creation, the consumption and cost the core derives from the index.
- [ ] Run the store validator once the GHCR image exists.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic after the first release.

## To confirm with a real account (built without one)

- [ ] HTTP Basic is accepted for every account (the OpenAPI description lists
      `Basic` next to `OAuth2` for every route); what smart-me answers to
      wrong credentials (401 assumed, 403 handled the same).
- [ ] The units: `activePowerUnit` "kW" or "W", `counterReadingUnit` "kWh"
      or "Wh" are read; any other text, or none, gives no value. If the API
      leaves the units out, nothing is published: then decide the default.
- [ ] Whether `counterReading` is the import or a net value on a two-way
      meter (the import register is preferred once seen); the sign of
      `activePower` while exporting (published as given).
- [ ] How often `valueDate` moves (the dedup on it), and the `Date` header
      on every answer (the age of the values uses it).
- [ ] Any rate limit of the API (none documented in the OpenAPI file; one
      request a minute by default).

## Later (not in v1)

- OAuth 2 (client credentials or authorization code): needs an application
  registered at smart-me.
- Water, gas, heat meters (volume sensors, out of the energy monitoring),
  virtual meters (type 13), charging stations.
- The relays (`switchOn`, `/actions`): a command, behind an option, never a
  `switch`.

## Decisions

- **Logo (2026-12-09)**: official logo taken from the header of https://web.smart-me.com (PNG); /agb-smart-me-ag/ and /impressum/ have no logo or brand rule (holder smart-me AG read in the footer); trademark notice kept.
- **Reference**: the official OpenAPI description
  (`api.smart-me.com/swagger/v1/swagger.json`, 2026-12-04, 200, 63 paths,
  none deprecated); `GET /Devices` without credentials answers 401, the API
  takes new clients. No third-party code read nor ported (no library with a
  license to check); see `THIRD_PARTY_NOTICES.md`.
- **SDK `^0.16.1`** (latest on npm on 2026-12-04). `gladys_version >=5.3.0`
  with `countries: ["CH"]` (lot 28 default; DE and AT left out),
  `categories: ["energy"]`, no `keywords`.
- **Version** 0.1.0 set once by hand (package, lock, manifest, image tag);
  the Release workflow owns it from now on. The User-Agent reads it from
  package.json.
- **One request per read**: `GET /Devices` gives every device with its last
  values; no per-device call (`/Values/{id}`), so the quota stays one request
  a minute whatever the number of meters.
- **Authentication**: HTTP Basic only, user name and password, never a
  redirect followed, a user name with a colon refused. Our own User-Agent
  `gladys-smart-me/<version> (+repo)`, never an app's.
- **Refused credentials**: 401 or 403 on `/Devices` (the only route) is
  final. In the process, the session of those credentials carries it, so
  other credentials saved are always tried (a new session); the same ones
  saved again stay refused (the test button gives one try). /data keeps two
  8-bit tags (two labels, salted HMAC), erased at the first success; after a
  restart they stop only the credentials of the start (one in 65,536 false
  match, the test button still tries).
- **/data**: asynchronous read, awaited 2 s at most at a start, read again
  every 10 s while unreadable or slow, one read at a time; unreadable is not
  empty: never written, no consumption index sent, the other values go on.
  Index entries under a salted key (never the device id); no serial number.
- **Index**: the import register once the meter showed one (never back to
  the total), else `counterReading`, through the guard of gladys-p1-monitor
  (as gladys-inexogy). Tariffs and export: plain sensors that never go down
  (a lower value is not sent).
- **Freshness**: `valueDate` against the `Date` header: > 15 min no live
  values, > 2 h (or `isEnabled: false`) nothing; a `valueDate` not after the
  last one seen is not published (kept in /data under a salted key with the
  time it changed, forgotten 30 days after; a date that cannot be read is
  compared by a short hash of its text). Age unknown (`valueDate` null,
  absent, without a zone or more than 15 min ahead; no `Date` header): no
  live value, the counters through the guard and `rising` only (review r1,
  I2/M1-M3). A device created again gets the current values (within the
  age limits).
- **Index register** (review r1, I1): `source` ('import' | 'total') decided
  at the first value of the feature (import if seen in this read or earlier
  in the process), kept in /data with the guard, never decided again; a read
  without it sends no index. A meter on its total that shows an import
  register later stays on the total (logged once; delete and create the
  device again to switch): no switch through the margin of the guard.
- **Names**: the user's own name at smart-me, cut to 30 characters, else
  "smart-me meter <last 4 digits>"; never the whole serial number.
- **getConfig in `connected`**: retried 10 s doubled up to 5 min with a
  status, cancelled by a stop or a start.
- **Mutants**: `scripts/mutants.json`, run one at a time with
  `node scripts/mutants.mjs` (baseline first). The `!session.boot` test of
  `isRefused` is in the list, killed by a white-box test (review r1, M5).
  The fake clock throws beyond 2,000 timers in one `advance`: a mutant
  without pace fails, never hangs (review r1, I3).

## Next patch

- Review r2 minors (`_lots/lot28/reviews/smart-me-r2.md`): N1, if /data is lost and the first reading has no import register, the total register is chosen for good (24 h stop scenario: 1,000 kWh counted): choose the total only after several readings without import; N2, staying on the total register is only logged at `info`: add a note to the status.
