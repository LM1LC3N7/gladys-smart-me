// -----------------------------------------------------------------------------
// Constants shared by the integration. Every key stored by Gladys (actions,
// manifest keys, external id type, feature keys in src/devices.js) is
// forever: never rename one.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

export const ACTIONS = { TEST: 'test_connection', ACCEPT_HELD: 'accept_held_index' };

/**
 * External ids (forever): `ext:<selector>:meter:<id>`, the `id` (a UUID)
 * smart-me gives the device (`GET /Devices`), in lower case. A device
 * without a usable id gets no Gladys device: it is counted in the status,
 * never guessed. Never the serial number (a meter identifier).
 */
export const DEVICE_TYPE = 'meter';
export const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `deviceEnergyType` of the OpenAPI description: only electricity meters are read. */
export const ENERGY_TYPE = { ELECTRICITY: 1 };

// --- The smart-me API (official OpenAPI description, api.smart-me.com/swagger) -----
export const API_HOST = 'api.smart-me.com';
export const API_BASE = `https://${API_HOST}`;
/** The version of the module, read from package.json (never written here by hand). */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
/** Our own User-Agent: the module tells who it is, never imitates an app. */
export const USER_AGENT = `gladys-smart-me/${VERSION} (+https://github.com/LM1LC3N7/gladys-smart-me)`;
/** 10 s per request, the body included. */
export const HTTP_TIMEOUT = 10_000;
/** A device is about 2 KiB of JSON: 1 MiB is far more than an account. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Electricity meters read at most per account. */
export const MAX_METERS = 20;
/** Devices of the list walked at most (any type). */
export const MAX_DEVICES = 500;
/** The longest device name shown (the Gladys lists cut longer ones). */
export const MAX_NAME = 30;

// --- Schedule ------------------------------------------------------------------------
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** One read every `poll_minutes`: 1 by default, 1 at least, 60 at most. */
export const POLL_DEFAULT_MIN = 1;
export const POLL_MIN_MIN = 1;
export const POLL_MAX_MIN = 60;
/** A failed read (network, odd answer): the next try doubles from the interval, up to this. */
export const RETRY_MAX = HOUR;
/** HTTP 429 or 5xx: a pause from 1 min to 6 h, kept in /data. */
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** The time of the last read is written in /data at most once per this delay. */
export const ATTEMPT_SAVE_EVERY = MINUTE;
/** Unchanged values are sent again after this delay (publishChangedStates heartbeat). */
export const STATE_HEARTBEAT = 10 * MINUTE;
/** Gladys could not give the configuration: asked again from 10 s, doubled up to 5 min. */
export const CONFIG_RETRY_MIN = 10 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;
/** The test button answers within this delay (the manifest gives it 30 s). */
export const TEST_ANSWER_WITHIN = 20 * SECOND;
/** The second click of "Accept the held index" must come within this delay of the first. */
export const ACCEPT_CONFIRM_WITHIN = 5 * MINUTE;
/**
 * The age of a device's values (`valueDate`), measured against the clock of
 * smart-me (the `Date` header of the answer; without it, never stale):
 * above LIVE_STALE_AFTER the live values (power, voltages) are not sent;
 * above OFFLINE_AFTER nothing of the meter is sent.
 */
export const LIVE_STALE_AFTER = 15 * MINUTE;
export const OFFLINE_AFTER = 2 * HOUR;
/** States sent to Gladys at most per minute (the core refuses more: 300), all meters together. */
export const STATES_PER_MINUTE = 280;

// --- /data ---------------------------------------------------------------------------
/** The first read of /data at a start is awaited at most this long. */
export const STORE_WAIT = 2 * SECOND;
/** /data unreadable or slow: read again on its own timer, one read at a time. */
export const STORE_RETRY = 10 * SECOND;
/** A larger file is not ours: unreadable (never taken for an empty state). */
export const MAX_STATE_BYTES = 1024 * 1024;

// --- Values ----------------------------------------------------------------------------
/** A power above this (W) is a glitch: not published. */
export const POWER_MAX = 1_000_000;
/** A voltage above this (V) is a glitch: not published. */
export const VOLTAGE_MAX = 1000;
/** A counter above this (kWh) is a glitch: never published. */
export const COUNTER_MAX = 1_000_000_000;

// --- Plausibility of the electricity index (the one Gladys bills) --------------------
/** A home never draws more than this on average between two reads (kW). */
export const INDEX_MAX_KW = 100;
/** kWh always accepted on top of INDEX_MAX_KW × hours (rounding, a late read). */
export const INDEX_SLACK_KWH = 0.5;
/** Index states kept in /data at most. */
export const MAX_KEPT_INDEXES = 256;
