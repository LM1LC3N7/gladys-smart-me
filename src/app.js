// -----------------------------------------------------------------------------
// The integration itself: the smart-me account read every `poll_minutes` (1 by
// default) with ONE request (GET /Devices), one Gladys device per electricity
// meter, the consumption index checked by its guard, the pauses and the
// refusal kept in /data, the test and accept buttons. index.js only wires the
// SDK handlers to it. Read-only: nothing is ever sent to smart-me but GETs.
//
// The pace is global and kept across restarts: never two reads less than an
// interval apart, whatever asks (a reconnection, a save of the form, the test
// button, the Discover tab, a device created, a restart of the container: the
// time of the last read is kept in /data, written BEFORE the read).
//
// A read belongs to its session (the client of one account): when the
// account changes, a late answer of the old one publishes nothing and sets no
// status (checked after every await). One read at a time.
//
// Credentials refused by smart-me (401 or 403 on /Devices, the only route):
// final, no new try by itself. In the process, the session of those
// credentials carries the refusal: other credentials saved are always tried
// (a new session), whatever their tags; the same ones saved again stay
// refused (the test button gives one try). Across a restart, /data keeps two
// 8-bit tags of the refused credentials (never more); they stop only the
// credentials configured at the start, and the test button still gives one
// try (never sooner than the interval). The refusal is erased by the first
// answer that accepts credentials.
//
// /data is read without blocking: at a start, its first read is awaited
// STORE_WAIT at most; unreadable or slow, it is read again on its own timer
// (STORE_RETRY, one read at a time). Until it reads, nothing is written there
// (never an overwrite of a file we could not read) and the consumption index
// is not sent (its guard lives there); the other values go on.
//
// Freshness: the values of a meter are dated by smart-me (`valueDate`) and
// measured against the clock of smart-me (its Date header). A `valueDate`
// equal to or older than the last one seen is not published again (never an
// old value as a new one); the last one seen is kept in /data (salted key),
// so a restart does not send it again either. Live values older than 15 min
// and anything older than 2 h are not sent. Without a readable `valueDate`
// (null, absent, without a zone) or without a Date header, the age is
// unknown: no live value (power, voltages) is sent, the counters only
// through their own checks (the guard, never lower).
//
// The consumption index reads ONE register per device feature, decided at
// its first value and kept in /data with its guard (`source`: 'import' or
// 'total'): never decided again by a restart nor by new credentials; a read
// without that register sends no index (never the other register).
//
// The created devices are read from `gladys.devices`, which the SDK keeps up
// to date: never a copy of our own.
//
// Two clocks: `now` (wall clock) dates the index and what /data keeps;
// `monotonic` paces the reads, so that a wall clock set back never stops them.
// After gladys-inexogy (approved), with the guard of gladys-p1-monitor.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import { isComplete, normalizeConfig } from './config.js';
import {
  ACCEPT_CONFIRM_WITHIN,
  ATTEMPT_SAVE_EVERY,
  CONFIG_RETRY_MAX,
  CONFIG_RETRY_MIN,
  ID_PATTERN,
  INDEX_MAX_KW,
  INDEX_SLACK_KWH,
  LIVE_STALE_AFTER,
  MAX_KEPT_INDEXES,
  OFFLINE_AFTER,
  PAUSE_MAX,
  PAUSE_MIN,
  RETRY_MAX,
  STATE_HEARTBEAT,
  STATES_PER_MINUTE,
  STORE_RETRY,
  STORE_WAIT,
  TEST_ANSWER_WITHIN,
} from './constants.js';
import {
  FEATURE,
  buildMeter,
  capabilitiesOfDevice,
  counterStates,
  deviceNameOf,
  ids,
  keepCreatedFeatures,
  liveStates,
  round,
} from './devices.js';
import { IndexGuard } from './guard.js';
import { T } from './i18n.js';
import { SmartMeClient, SmartMeError } from './smartme/client.js';
import {
  capabilitiesOf,
  indexRegisterOf,
  indexSourceOf,
  mergeCapabilities,
} from './smartme/model.js';
import { createFileStore, indexKey, refusedTags, seenKey } from './store.js';

const defaultTimers = { setTimeout, clearTimeout };
const MINUTE = 60_000;
const HEX64 = /^[0-9a-f]{64}$/;
const KEY = /^[0-9a-f]{32}$/;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isByte = (value) => Number.isInteger(value) && value >= 0 && value <= 255;

/** The value Gladys already holds for a feature of a created device, when it says so. */
function lastValueOf(device, featureId) {
  const feature = (device?.features ?? []).find((f) => f.external_id === featureId);
  const value = Number(feature?.last_value);
  const at = Date.parse(feature?.last_value_changed ?? '');
  return feature?.last_value !== null &&
    feature?.last_value !== undefined &&
    feature?.last_value !== '' &&
    Number.isFinite(value) &&
    value > 0 &&
    Number.isFinite(at)
    ? { value, at }
    : undefined;
}

/** A pause read back from /data: `{ until, count, code, status }`, its end capped from now. */
function validPause(pause, now) {
  if (
    !isObject(pause) ||
    !finite(pause.until) ||
    !Number.isInteger(pause.count) ||
    pause.count < 1 ||
    (pause.code !== 'rate_limited' && pause.code !== 'server')
  ) {
    return undefined;
  }
  return {
    until: Math.min(pause.until, now + PAUSE_MAX),
    count: Math.min(pause.count, 32),
    code: pause.code,
    status: Number.isInteger(pause.status) ? pause.status : null,
  };
}

/** The refusal read back from /data: `{ tags: [a, b], at, status }`. */
const validRefused = (refused, now) =>
  isObject(refused) &&
  Array.isArray(refused.tags) &&
  refused.tags.length === 2 &&
  refused.tags.every(isByte)
    ? {
        tags: [refused.tags[0], refused.tags[1]],
        at: finite(refused.at) ? Math.min(refused.at, now) : now,
        status: Number.isInteger(refused.status) ? refused.status : null,
      }
    : undefined;

/** The index states kept in /data: plain objects under salted keys only. */
function keptIndexes(indexes) {
  if (!isObject(indexes)) {
    return {};
  }
  const kept = {};
  for (const [key, value] of Object.entries(indexes)) {
    if (KEY.test(key) && isObject(value)) {
      kept[key] = value;
    }
  }
  return kept;
}

const HEX16 = /^[0-9a-f]{16}$/;
const SEEN_KEEP = 30 * 24 * 60 * MINUTE;
const isSource = (value) => value === 'import' || value === 'total';

/** The last `valueDate` seen of each meter kept in /data: `{ at?, text?, changedAt }` by salted key. */
function keptSeen(seen, now) {
  if (!isObject(seen)) {
    return {};
  }
  const kept = {};
  for (const [key, value] of Object.entries(seen)) {
    if (!KEY.test(key) || !isObject(value)) continue;
    const at = finite(value.at) ? value.at : undefined;
    const text = typeof value.text === 'string' && HEX16.test(value.text) ? value.text : undefined;
    // A time of change in the future is not one.
    const changedAt =
      finite(value.changedAt) && value.changedAt <= now ? value.changedAt : undefined;
    if ((at !== undefined || text !== undefined) && changedAt !== undefined) {
      kept[key] = { at, text, changedAt };
    }
  }
  return kept;
}

/** A register as an index: above 0, 3 decimals, else undefined. */
const indexValueOf = (energy) => (finite(energy) && energy > 0 ? round(energy, 3) : undefined);

export class SmartMeApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'smart-me' }),
    now = Date.now,
    monotonic = () => performance.now(),
    timers = defaultTimers,
    clientFactory = (options) => new SmartMeClient(options),
    store = createFileStore(),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.clientFactory = clientFactory;
    /** /data: salt, pace, pause, refusal, index guards. */
    this.store = store;
    this.savedKey = undefined;
    this.config = normalizeConfig();
    /**
     * `{ client, boot, refused?, accepted? }` of the current credentials;
     * replaced (never reused) when they change. `boot`: the session of the
     * credentials found at the start, the only one the tags of /data stop.
     */
    this.session = undefined;
    this.running = false;
    this.timer = undefined;
    this.busy = undefined;
    this.loopRun = Promise.resolve();
    this.lifecycle = Promise.resolve();
    this.lastStatus = undefined;
    this.configTimer = undefined;
    this.configFailures = 0;

    /** /data: 'unknown' (not read yet), 'ok' or 'unreadable' (`memoryCode` says why). */
    this.memory = 'unknown';
    this.memoryCode = undefined;
    this.loading = undefined;
    this.memoryTimer = undefined;
    this.salt = undefined;
    this.pause = undefined;
    /** The refusal kept in /data (tags), for the credentials of the start. */
    this.refusal = undefined;
    this.lastAttemptAt = undefined;
    this.savedAttemptAt = undefined;
    /** Monotonic time of the last read started. */
    this.lastReadAt = undefined;
    /** The index states read from /data, by salted key. */
    this.kept = {};
    /** Salted keys of index features created again before /data was read: their old state is dropped. */
    this.fresh = new Set();
    /** By index feature external id: IndexGuard and its label. */
    this.guards = new Map();
    this.labels = new Map();
    /** By index feature external id: the register it reads ('import' | 'total'), kept in /data. */
    this.sources = new Map();
    /** By index feature external id: a register other than its source was seen (logged once). */
    this.otherRegister = new Set();
    /** By plain counter feature external id: the last value sent (a lifetime counter never goes down). */
    this.floors = new Map();
    /**
     * By meter id: the `valueDate` last seen, `{ at?, text?, changedAt }`
     * (`text`: a short hash of a date we cannot read); kept in /data under a
     * salted key (`keptSeen`), so that neither new credentials nor a restart
     * publish the same reading again.
     */
    this.valueDates = new Map();
    this.keptSeen = {};
    /** Meter ids whose device was created again before /data was read: their date kept is dropped. */
    this.freshMeters = new Set();
    /** Bumped by every stop: a `connected` running across one gives up. */
    this.stops = 0;
    /** States sent to Gladys: `[{ at (monotonic), count }]`, the last minute. */
    this.sent = [];
    this.pendingAccept = undefined;
    this.resetReads();
  }

  /** What belongs to one account: forgotten when it changes. */
  resetReads() {
    /** The last read: `{ at (monotonic), kind: 'ok' | 'error', count?, err? }`. */
    this.outcome = undefined;
    /** The device list: `{ meters, skipped, unsupported, truncated }`. */
    this.meterList = undefined;
    /** The last read: `{ entries: [{ meter, offline, stale, repeat }] }`. */
    this.data = undefined;
    /** By meter id: what its values showed, only grows. */
    this.caps = new Map();
    this.failures = 0;
    this.nextTryAt = undefined;
    this.lastError = undefined;
    this.notes = freshNotes();
    this.discoveredKey = undefined;
  }

  // --- Lifecycle -------------------------------------------------------------

  start(raw = {}) {
    return this.serialize(() => this.doStart(raw));
  }

  /** Stops the reads; /data written once more, never awaited beyond STORE_WAIT. */
  stop() {
    // At once, not when the queue reaches it: a `connected` waiting for
    // getConfig sees it.
    this.stops += 1;
    return this.serialize(async () => {
      this.doStop();
      await this.bounded(this.saveState());
    });
  }

  /** Resolves once every queued start/stop and the read running are done (tests). */
  async idle() {
    await this.lifecycle;
    await this.loopRun;
    await this.busy;
  }

  serialize(job) {
    const run = this.lifecycle.then(job, job);
    this.lifecycle = run.catch(() => {});
    return run;
  }

  /** `promise`, or nothing after STORE_WAIT: never an endless wait for /data. */
  async bounded(promise) {
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, STORE_WAIT);
    });
    try {
      await Promise.race([promise.catch(() => {}), late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  async doStart(raw) {
    this.doStop();
    const config = normalizeConfig(raw);
    const first = this.session === undefined;
    const changed =
      first || config.username !== this.config.username || config.password !== this.config.password;
    this.config = config;
    if (changed) {
      this.session = {
        client: isComplete(config)
          ? this.clientFactory({ username: config.username, password: config.password })
          : undefined,
        boot: first,
      };
      if (!first) {
        // Other credentials: always tried; the refusal kept for the former
        // ones is lifted. The pace stays (never two reads less than an
        // interval apart), and so does a pause of the cloud.
        this.refusal = undefined;
        this.resetReads();
        await this.saveState();
      }
    }
    this.pendingAccept = undefined;
    this.running = true;
    if (this.memory !== 'ok') {
      await this.bounded(this.loadMemory());
      if (this.memory === 'unknown') {
        this.memory = 'unreadable';
        this.memoryCode = 'slow';
      }
      this.scheduleMemory();
    }
    // The core keeps the connection status, the Discovery list and the last
    // values in memory: a restarted Gladys has lost them, so they are always
    // sent again (the values at the next read with new values).
    this.lastStatus = undefined;
    this.discoveredKey = undefined;
    this.gladys.forgetPublishedStates?.();
    if (!this.session.client) {
      await this.setStatus(false, T.incomplete);
      return;
    }
    await this.discover();
    await this.updateStatus();
    this.schedule();
  }

  doStop() {
    this.stops += 1;
    this.running = false;
    if (this.timer !== undefined) {
      this.timers.clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.memoryTimer !== undefined) {
      this.timers.clearTimeout(this.memoryTimer);
      this.memoryTimer = undefined;
    }
    if (this.configTimer !== undefined) {
      this.timers.clearTimeout(this.configTimer);
      this.configTimer = undefined;
    }
  }

  /**
   * The `connected` event: the configuration asked to Gladys, then a start.
   * When Gladys cannot give it, a status says so and it is asked again,
   * spaced (10 s doubled up to 5 min), without end; a stop or a start
   * cancels the retry.
   */
  async connected(getConfig) {
    if (this.configTimer !== undefined) {
      this.timers.clearTimeout(this.configTimer);
      this.configTimer = undefined;
    }
    // A stop (or a start) while Gladys answers: this one gives up, no timer.
    const stops = this.stops;
    let config;
    try {
      config = await getConfig();
    } catch (err) {
      if (this.stops !== stops) return;
      this.configFailures = Math.min((this.configFailures ?? 0) + 1, 16);
      const wait = Math.min(CONFIG_RETRY_MIN * 2 ** (this.configFailures - 1), CONFIG_RETRY_MAX);
      this.logger.warn(`Reading the configuration failed (${err?.name ?? 'Error'})`);
      await this.setStatus(false, T.configUnread(wait));
      if (this.stops !== stops) return;
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = undefined;
        return this.connected(getConfig).catch(() => {});
      }, wait);
      return;
    }
    if (this.stops !== stops) return;
    this.configFailures = 0;
    await this.start(config);
  }

  // --- /data -------------------------------------------------------------------------

  /** One read of /data at a time; a read running is shared. */
  loadMemory() {
    if (!this.loading) {
      this.loading = (async () => {
        let result;
        try {
          result = await this.store.load();
        } catch {
          result = { ok: false, code: 'error' };
        }
        await this.applyMemory(result);
      })().finally(() => {
        this.loading = undefined;
      });
    }
    return this.loading;
  }

  /** While /data is not read: a new try every STORE_RETRY, one at a time. */
  scheduleMemory() {
    if (this.memory === 'ok' || !this.running || this.memoryTimer !== undefined) {
      return;
    }
    this.memoryTimer = this.timers.setTimeout(() => {
      this.memoryTimer = undefined;
      if (!this.loading) {
        this.loadMemory().catch(() => {});
      }
      this.scheduleMemory();
    }, STORE_RETRY);
  }

  /**
   * What /data holds, merged with what this process learnt meanwhile (a
   * read, a pause, a refusal): the later attempt and the later pause win.
   */
  async applyMemory(result) {
    if (this.memory === 'ok') {
      return;
    }
    if (!result?.ok) {
      const first = this.memory === 'unknown';
      this.memory = 'unreadable';
      this.memoryCode = typeof result?.code === 'string' ? result.code.slice(0, 20) : 'error';
      if (first) {
        this.logger.warn(`smart-me state in /data unreadable (${this.memoryCode})`);
      }
      return;
    }
    const data = result.data;
    const at = this.now();
    const mono = this.monotonic();
    this.salt = typeof data.salt === 'string' && HEX64.test(data.salt) ? data.salt : this.newSalt();
    const pause = validPause(data.pause, at);
    if (pause && (!this.pause || pause.until > this.pause.until)) {
      this.pause = pause;
    }
    const attempt = finite(data.lastAttemptAt) ? Math.min(data.lastAttemptAt, at) : undefined;
    if (
      attempt !== undefined &&
      (this.lastAttemptAt === undefined || attempt > this.lastAttemptAt)
    ) {
      // The next read never comes sooner than the interval after it.
      this.lastAttemptAt = attempt;
      this.savedAttemptAt = attempt;
      this.lastReadAt = mono - (at - attempt);
    }
    // The refusal kept stops only the credentials of the start, never
    // credentials saved since, nor ones smart-me accepted in this process.
    this.refusal =
      this.session?.boot && !this.session.accepted ? validRefused(data.refused, at) : undefined;
    this.kept = keptIndexes(data.indexes);
    this.keptSeen = keptSeen(data.seen, at);
    // Devices created again before /data read: their former state is dropped.
    for (const id of this.fresh) delete this.kept[indexKey(this.salt, id)];
    this.fresh.clear();
    for (const id of this.freshMeters) delete this.keptSeen[seenKey(this.salt, id)];
    this.freshMeters.clear();
    const wasUnreadable = this.memory === 'unreadable';
    this.memory = 'ok';
    this.memoryCode = undefined;
    if (this.memoryTimer !== undefined) {
      this.timers.clearTimeout(this.memoryTimer);
      this.memoryTimer = undefined;
    }
    await this.saveState();
    if (wasUnreadable) {
      this.logger.info('smart-me state in /data read');
      if (this.running && this.session?.client) {
        await this.updateStatus();
        // A refusal found in /data stops the timer of the next read.
        this.schedule();
      }
    }
  }

  /**
   * The dates seen to keep: those of this process, and those kept in /data
   * seen within SEEN_KEEP (a meter gone from the account is forgotten).
   */
  seenToSave() {
    const seen = {};
    const limit = this.now() - SEEN_KEEP;
    for (const [key, entry] of Object.entries(this.keptSeen)) {
      if (entry.changedAt >= limit) seen[key] = entry;
    }
    for (const [id, entry] of this.valueDates) {
      seen[seenKey(this.salt, id)] = {
        ...(entry.at !== undefined ? { at: entry.at } : {}),
        ...(entry.text !== undefined ? { text: entry.text } : {}),
        changedAt: entry.changedAt,
      };
    }
    return seen;
  }

  /** The `valueDate` last seen of a meter: this process, else /data. */
  lastSeen(id) {
    const mine = this.valueDates.get(id);
    const kept = this.memory === 'ok' ? this.keptSeen[seenKey(this.salt, id)] : undefined;
    if (!mine) return kept;
    if (!kept) return mine;
    return {
      at: Math.max(mine.at ?? -Infinity, kept.at ?? -Infinity),
      text: mine.text ?? kept.text,
      changedAt: mine.changedAt,
    };
  }

  /**
   * Whether this reading of `meter` was seen already: its date not after the
   * last one seen, or the same text of a date we cannot read. A reading not
   * seen becomes the last one.
   */
  seenAgain(meter) {
    const last = this.lastSeen(meter.id);
    if (meter.valueDate !== undefined) {
      if (last?.at !== undefined && Number.isFinite(last.at) && meter.valueDate <= last.at) {
        return true;
      }
      this.valueDates.set(meter.id, { at: meter.valueDate, changedAt: this.now() });
      return false;
    }
    if (meter.valueDateText !== undefined) {
      const text = textHash(meter.valueDateText);
      if (last?.text === text) {
        return true;
      }
      this.valueDates.set(meter.id, {
        at: Number.isFinite(last?.at) ? last.at : undefined,
        text,
        changedAt: this.now(),
      });
    }
    return false;
  }

  newSalt() {
    return randomBytes(32).toString('hex');
  }

  /** The feature external ids of every created device. */
  createdFeatureIds() {
    const set = new Set();
    for (const device of this.gladys.devices ?? []) {
      for (const feature of device.features ?? []) {
        if (typeof feature?.external_id === 'string') set.add(feature.external_id);
      }
    }
    return set;
  }

  /**
   * Keeps the salt, the pace, the pause, the refusal and the guards in /data
   * when they changed; never while /data could not be read (no overwrite).
   * The state of an index of a created device, or of a value held, is never
   * dropped: only the entries of features no device has.
   */
  async saveState() {
    if (this.memory !== 'ok') {
      return;
    }
    const indexes = {};
    for (const [id, guard] of this.guards) {
      indexes[indexKey(this.salt, id)] = {
        guard: guard.state(),
        source: this.sources.get(id) ?? null,
      };
    }
    const created = new Set([...this.createdFeatureIds()].map((id) => indexKey(this.salt, id)));
    for (const [key, entry] of Object.entries(this.kept)) {
      if (key in indexes) continue;
      if (created.has(key) || isObject(entry.guard?.held)) {
        indexes[key] = entry;
      }
    }
    const entries = Object.entries(indexes);
    if (entries.length > MAX_KEPT_INDEXES) {
      this.logger.warn(`smart-me: ${entries.length} index states, more than expected`);
    }
    const seen = this.seenToSave();
    const refused = this.session?.refused
      ? {
          tags: refusedTags(this.salt, this.config),
          at: this.session.refused.at,
          status: this.session.refused.status,
        }
      : (this.refusal ?? null);
    const state = {
      salt: this.salt,
      pause: this.pause ?? null,
      refused,
      lastAttemptAt: this.lastAttemptAt ?? null,
      indexes,
      seen,
    };
    const key = JSON.stringify(state);
    if (key === this.savedKey) {
      return;
    }
    try {
      await this.store.save(state);
      this.savedKey = key;
      this.kept = indexes;
      this.keptSeen = seen;
    } catch (err) {
      this.logger.warn(`Saving the smart-me state in /data failed (${err?.code ?? 'error'})`);
    }
  }

  // --- Pace ------------------------------------------------------------------

  interval() {
    return this.config.pollMinutes * MINUTE;
  }

  /** Whether the credentials of the configuration are refused (in this process, or by /data at the start). */
  isRefused() {
    const session = this.session;
    if (!session?.client) {
      return false;
    }
    if (session.refused) {
      return true;
    }
    if (!session.boot || session.accepted || !this.refusal || this.memory !== 'ok') {
      return false;
    }
    const [a, b] = refusedTags(this.salt, this.config);
    return this.refusal.tags[0] === a && this.refusal.tags[1] === b;
  }

  /** The HTTP status of the refusal in force, when there was one. */
  refusedStatus() {
    return this.session?.refused?.status ?? this.refusal?.status ?? null;
  }

  /**
   * The monotonic time from which the next read may start (pace, retries,
   * pause), from the caller's instant `mono`: the clock is read once per
   * decision, never again here (or no read would ever be due).
   */
  dueAt(mono) {
    let due = this.lastReadAt === undefined ? mono : this.lastReadAt + this.interval();
    if (this.nextTryAt !== undefined) {
      due = Math.max(due, this.nextTryAt);
    }
    const now = this.now();
    if (this.pause && now < this.pause.until) {
      due = Math.max(due, mono + this.pauseLeft(now));
    }
    return due;
  }

  /** The time left in the pause, never above PAUSE_MAX at each use (a wall clock set back). */
  pauseLeft(now = this.now()) {
    if (!this.pause) {
      return 0;
    }
    if (this.pause.until - now > PAUSE_MAX) {
      this.pause = { ...this.pause, until: now + PAUSE_MAX };
    }
    return Math.max(0, this.pause.until - now);
  }

  /** One timer: the next read when it is due; none while the credentials are refused. */
  schedule() {
    if (this.timer !== undefined) {
      this.timers.clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.running || !this.session?.client || this.isRefused()) {
      return;
    }
    const mono = this.monotonic();
    const wait = Math.max(0, this.dueAt(mono) - mono);
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      this.loopRun = this.loop();
      return this.loopRun;
    }, wait);
  }

  async loop() {
    const session = this.session;
    try {
      await this.tick();
    } catch (err) {
      this.logger.error(`smart-me: unexpected error (${err?.name ?? 'Error'})`);
    }
    if (session === this.session && this.running) {
      this.schedule();
    }
  }

  /**
   * One read when it is due; a read running is never doubled. A read of a
   * former account is let finish (it publishes nothing), then this one runs.
   */
  tick(options) {
    if (this.busy) {
      if (this.busySession === this.session) {
        return this.busy;
      }
      return this.busy.then(() => this.tick(options));
    }
    this.busySession = this.session;
    this.busy = this.read(options).finally(() => {
      this.busy = undefined;
    });
    return this.busy;
  }

  /** `retryRefused`: the test button's one try with refused credentials. */
  async read({ retryRefused = false } = {}) {
    const session = this.session;
    const client = session?.client;
    if (!client || !this.running) {
      return;
    }
    if (this.isRefused() && !retryRefused) {
      return;
    }
    const mono = this.monotonic();
    if (mono < this.dueAt(mono)) {
      return;
    }
    /** Another account (or a stop) during an await: this read gives up, silently. */
    const gone = () => session !== this.session || !this.running;
    this.lastReadAt = mono;
    // Kept BEFORE the request: a restart during it never reads again sooner.
    await this.saveAttempt(this.now());
    if (gone()) return;
    let answer;
    try {
      answer = await client.readDevices();
    } catch (err) {
      if (gone()) return;
      await this.failed(err, mono, gone);
      return;
    }
    if (gone()) return;
    await this.accepted(session);
    if (gone()) return;
    await this.succeeded(answer, mono, gone);
  }

  async saveAttempt(now) {
    this.lastAttemptAt = now;
    if (
      this.savedAttemptAt === undefined ||
      now < this.savedAttemptAt ||
      now - this.savedAttemptAt >= ATTEMPT_SAVE_EVERY
    ) {
      this.savedAttemptAt = now;
      await this.saveState();
    }
  }

  /**
   * smart-me accepted the credentials of the current session: the refusal
   * (of these credentials or of former ones) is erased at once: /data never
   * keeps the tags of refused credentials after a success.
   */
  async accepted(session) {
    if (session !== this.session) {
      return;
    }
    session.accepted = true;
    session.refused = undefined;
    if (this.refusal) {
      this.refusal = undefined;
    }
    await this.saveState();
  }

  // --- Outcomes ----------------------------------------------------------------

  async succeeded({ list, date }, mono, gone) {
    this.failures = 0;
    this.nextTryAt = undefined;
    this.lastError = undefined;
    this.pause = undefined;
    this.meterList = list;
    const entries = [];
    let stale = 0;
    let offline = 0;
    let undated = 0;
    for (const listed of list.meters) {
      // A valueDate far ahead of the clock (of smart-me, else of Gladys) is
      // not one: never kept as the last seen (it would stop every later one).
      const clock = date ?? this.now();
      const meter =
        listed.valueDate !== undefined && listed.valueDate > clock + LIVE_STALE_AFTER
          ? { ...listed, valueDate: undefined }
          : listed;
      // Aged only against the clock of smart-me; without it (or without a
      // readable valueDate), the age is unknown: no live value.
      const age =
        date !== undefined && meter.valueDate !== undefined ? date - meter.valueDate : undefined;
      const entry = {
        meter,
        offline: !meter.enabled || (age !== undefined && age > OFFLINE_AFTER),
        stale: age !== undefined && age > LIVE_STALE_AFTER,
        undated: age === undefined,
        repeat: this.seenAgain(meter),
      };
      if (entry.offline) offline += 1;
      else if (entry.stale) stale += 1;
      else if (entry.undated) undated += 1;
      this.caps.set(
        meter.id,
        mergeCapabilities(this.caps.get(meter.id), capabilitiesOf(meter.values)),
      );
      entries.push(entry);
    }
    this.data = { entries };
    let empty = 0;
    for (const entry of entries) {
      if (!this.buildOf(entry.meter)) empty += 1;
    }
    this.notes = {
      ...freshNotes(),
      truncated: list.truncated,
      skipped: list.skipped,
      unsupported: list.unsupported + empty,
      stale,
      offline,
      undated,
    };
    this.outcome = { at: mono, kind: 'ok', count: list.meters.length };
    await this.discover();
    if (gone()) return;
    await this.publishAll(gone);
    if (gone()) return;
    await this.saveState();
    if (gone()) return;
    await this.updateStatus();
  }

  setPause(err) {
    const count = (this.pause?.count ?? 0) + 1;
    const asked = finite(err.retryAfter) ? err.retryAfter : PAUSE_MIN * 2 ** (count - 1);
    const wait = Math.min(Math.max(asked, PAUSE_MIN), PAUSE_MAX);
    this.pause = {
      until: this.now() + wait,
      count: Math.min(count, 32),
      code: err.code,
      status: Number.isInteger(err.status) ? err.status : null,
    };
  }

  async failed(err, mono, gone) {
    const code = err?.code ?? 'error';
    // Our own words only (SmartMeError codes): never a text of the cloud.
    this.logger.warn(
      `smart-me read failed: ${code}${Number.isInteger(err?.status) ? ` ${err.status}` : ''}`,
    );
    this.outcome = { at: mono, kind: 'error', err };
    if (err instanceof SmartMeError && err.final) {
      // Refused credentials: final, kept in /data, no new try by itself.
      this.session.refused = {
        at: this.now(),
        status: Number.isInteger(err.status) ? err.status : null,
      };
      this.failures = 0;
      this.nextTryAt = undefined;
      this.lastError = undefined;
      await this.saveState();
      if (gone()) return;
      await this.updateStatus();
      return;
    }
    if (code === 'rate_limited' || code === 'server') {
      this.setPause(err);
      await this.saveState();
      if (gone()) return;
      await this.updateStatus();
      return;
    }
    // Network, odd answer: retries doubled from the interval.
    const wait = Math.min(this.interval() * 2 ** this.failures, RETRY_MAX);
    this.failures += 1;
    this.lastError = err;
    this.nextTryAt = mono + wait;
    await this.updateStatus();
  }

  // --- Status ------------------------------------------------------------------

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) {
      return;
    }
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`setConnectionStatus failed (${err?.name ?? 'Error'})`));
  }

  async updateStatus() {
    const [connected, message] = this.currentStatus();
    await this.setStatus(connected, message);
  }

  /** The status from what is known now: never a read. */
  currentStatus() {
    if (!this.session?.client) {
      return [false, T.incomplete];
    }
    if (this.isRefused()) {
      return [false, T.refused(this.refusedStatus())];
    }
    const held = this.heldItems();
    const notes = held.length > 0 ? [T.notes.held(held)] : [];
    if (this.memory !== 'ok') notes.push(T.notes.memory);
    const now = this.now();
    if (this.pause && now < this.pause.until) {
      return [false, T.paused(this.pause, this.pauseLeft(now), notes)];
    }
    if (this.lastError && this.failures > 0) {
      const wait = Math.max(0, (this.nextTryAt ?? 0) - this.monotonic());
      return [false, T.unreachable(this.lastError, wait, notes)];
    }
    if (!this.data || !this.meterList) {
      const mono = this.monotonic();
      return [true, T.waiting(Math.max(0, this.dueAt(mono) - mono))];
    }
    const list = this.meterList;
    if (list.meters.length === 0 && list.skipped === 0 && list.unsupported === 0) {
      return [true, T.noMeter];
    }
    const extra = [];
    if (list.meters.length > 0 && this.createdDevices().length === 0) {
      extra.push(T.notes.noDevice);
    }
    if (this.notes.truncated) extra.push(T.notes.truncated);
    if (this.notes.skipped > 0) extra.push(T.notes.skipped(this.notes.skipped));
    if (this.notes.unsupported > 0) extra.push(T.notes.unsupported(this.notes.unsupported));
    if (this.notes.offline > 0) extra.push(T.notes.offline(this.notes.offline));
    if (this.notes.stale > 0) extra.push(T.notes.stale(this.notes.stale));
    if (this.notes.undated > 0) extra.push(T.notes.undated(this.notes.undated));
    if (this.notes.budget) extra.push(T.notes.budget);
    return [true, T.ok(list.meters.length, [...extra, ...notes])];
  }

  // --- Devices -----------------------------------------------------------------------

  createdOf(externalId) {
    return (this.gladys.devices ?? []).find((d) => d.external_id === externalId);
  }

  /** The device of a meter from what its values showed and what its created device carries. */
  buildOf(meter) {
    const created = this.createdOf(ids(this.gladys, meter.id).device);
    const caps = mergeCapabilities(this.caps.get(meter.id), capabilitiesOfDevice(created));
    const built = buildMeter(this.gladys, meter, caps);
    return built ? keepCreatedFeatures(built, created) : undefined;
  }

  /** The devices of the meter list, each with the features of its created device kept. */
  devices() {
    if (!this.meterList) {
      return [];
    }
    return this.meterList.meters.map((m) => this.buildOf(m)).filter(Boolean);
  }

  /** The created devices of the meter list. */
  createdDevices() {
    return this.devices()
      .map((d) => this.createdOf(d.external_id))
      .filter(Boolean);
  }

  /** Publishes the Discovery list when it changed (always after a start). */
  async discover() {
    if (!this.meterList || !this.session?.client) {
      return;
    }
    const devices = this.devices();
    const key = JSON.stringify(devices);
    if (key === this.discoveredKey) {
      return;
    }
    this.discoveredKey = key;
    await this.gladys.publishDiscoveredDevices(devices).catch((err) => {
      this.discoveredKey = undefined;
      this.logger.warn(`Publishing the smart-me devices failed (${err?.name ?? 'Error'})`);
    });
  }

  /** The Discover tab asks: the known devices, never a read (the next one comes at its time). */
  async scan() {
    this.discoveredKey = undefined;
    await this.discover();
  }

  /** Whether `id` is the external id of a meter of this integration (`ext:<selector>:meter:<uuid>`). */
  isMeterId(id) {
    if (typeof id !== 'string') {
      return false;
    }
    const probe = ids(this.gladys, 'x').device;
    const prefix = probe.slice(0, -1);
    return id.startsWith(prefix) && ID_PATTERN.test(id.slice(prefix.length));
  }

  async onDeviceCreated(device) {
    const id = device?.external_id;
    // Any meter id of this integration, from its form alone: the device list
    // may not be read yet after a restart.
    if (!this.isMeterId(id)) {
      return;
    }
    // A new device: no reference of its index yet (nor a state kept in /data
    // for a deleted device of the same id). Its values come at the next read.
    const indexId = `${id}:${FEATURE.CONSUMPTION_INDEX}`;
    const meterId = id.slice(id.lastIndexOf(':') + 1);
    this.guards.delete(indexId);
    this.labels.delete(indexId);
    this.sources.delete(indexId);
    this.otherRegister.delete(indexId);
    // A meter seen before: its current values are new for this device (still
    // within the limits of age).
    this.valueDates.delete(meterId);
    for (const key of [...this.floors.keys()]) {
      if (key.startsWith(`${id}:`)) this.floors.delete(key);
    }
    this.pendingAccept = undefined;
    if (this.memory === 'ok') {
      delete this.kept[indexKey(this.salt, indexId)];
      delete this.keptSeen[seenKey(this.salt, meterId)];
      this.savedKey = undefined;
      await this.saveState();
    } else {
      // Dropped when /data reads (its salt is there).
      this.fresh.add(indexId);
      this.freshMeters.add(meterId);
    }
    this.discoveredKey = undefined;
    await this.updateStatus();
  }

  async onDeviceUpdated(device) {
    if (this.devices().some((d) => d.external_id === device?.external_id)) {
      this.discoveredKey = undefined;
      await this.updateStatus();
    }
  }

  // --- Values ------------------------------------------------------------------------

  /** The guard of the index feature of a created device, from Gladys and /data. */
  guardOf(created, id) {
    if (!this.guards.has(id)) {
      const saved = this.kept[indexKey(this.salt, id)];
      // The register of this index, as decided at its first value.
      if (isSource(saved?.source) && !this.sources.has(id)) this.sources.set(id, saved.source);
      this.guards.set(
        id,
        new IndexGuard(lastValueOf(created, id), saved?.guard, this.now(), {
          maxKw: INDEX_MAX_KW,
          slackKwh: INDEX_SLACK_KWH,
        }),
      );
    }
    return this.guards.get(id);
  }

  /**
   * The value of the consumption index to send, through its guard: the
   * register when plausible, the last accepted one while a value is held,
   * else undefined. Never while /data is not read (the guard and the source
   * live there). The register is the source of the feature, decided at its
   * first value and never again (a meter indexed on its total that shows an
   * import register later stays on the total: delete and create the device
   * again to switch); a read without it sends no index.
   */
  indexFor(created, external, values, caps, label) {
    const id = external.feature(FEATURE.CONSUMPTION_INDEX);
    if (this.memory !== 'ok' || !(created.features ?? []).some((f) => f.external_id === id)) {
      return undefined;
    }
    const guard = this.guardOf(created, id);
    this.labels.set(id, label);
    let source = this.sources.get(id);
    if (source === undefined) {
      source = indexSourceOf(values, caps);
      if (source !== undefined) this.sources.set(id, source);
    } else if (source === 'total' && indexValueOf(values?.import) !== undefined) {
      if (!this.otherRegister.has(id)) {
        this.otherRegister.add(id);
        this.logger.info(
          'smart-me: an import register appeared on a meter indexed on its total; the index stays on the total (create the device again to switch)',
        );
      }
    }
    const value = indexValueOf(indexRegisterOf(values, source));
    if (value === undefined) {
      return guard.held ? guard.last?.value : undefined;
    }
    const plausible = guard.accept(value, this.now());
    if (!plausible && guard.held) {
      this.logger.warn(
        `smart-me consumption index ${guard.held.direction === 'down' ? 'drop' : 'jump'} held back`,
      );
    }
    // While a value is held, the last accepted one is sent again (no delta for the core).
    return plausible ? value : guard.held ? guard.last?.value : undefined;
  }

  /**
   * A plain lifetime counter (tariffs, export) never goes down: a value
   * under the last one sent (or the one Gladys holds) is not sent.
   */
  rising(created, states) {
    const index = `:${FEATURE.CONSUMPTION_INDEX}`;
    return states.filter((s) => {
      const id = s.device_feature_external_id;
      if (id.endsWith(index)) return true;
      const floor = this.floors.get(id) ?? lastValueOf(created, id)?.value;
      if (floor !== undefined && s.state < floor) return false;
      this.floors.set(id, s.state);
      return true;
    });
  }

  /** Every state of the last read, the index through its guard. */
  async publishAll(gone) {
    const states = [];
    for (const entry of this.data.entries) {
      const { meter, offline, stale, undated, repeat } = entry;
      if (offline || repeat) {
        // Silent, disabled, or the same values as the last read: nothing sent
        // (never an old value as a new one).
        continue;
      }
      const external = ids(this.gladys, meter.id);
      const created = this.createdOf(external.device);
      if (!created) {
        continue;
      }
      const caps = this.caps.get(meter.id);
      const v = meter.values;
      const index = this.indexFor(created, external, v, caps, deviceNameOf(meter));
      states.push(
        ...this.allowed(created, [
          ...this.rising(created, counterStates(external, v, index)),
          // Live values only with a known age under 15 min.
          ...(stale || undated ? [] : liveStates(external, v)),
        ]),
      );
    }
    // The guards are in /data BEFORE Gladys gets the values: a crash in
    // between never sends an index /data does not know.
    await this.saveState();
    if (gone()) return;
    await this.publishStates(states, gone);
  }

  /** Only the features the created device has (they are fixed at its creation). */
  allowed(created, states) {
    const features = created.features ? new Set(created.features.map((f) => f.external_id)) : null;
    return features ? states.filter((s) => features.has(s.device_feature_external_id)) : states;
  }

  /** Room left in the budget of the last minute (all publications together). */
  room() {
    const mono = this.monotonic();
    this.sent = this.sent.filter((s) => mono - s.at < MINUTE);
    return STATES_PER_MINUTE - this.sent.reduce((n, s) => n + s.count, 0);
  }

  /**
   * The states sent within the budget of STATES_PER_MINUTE: the indexes
   * first, then the others; what does not fit waits for the next read
   * (publishChangedStates only counts what changed).
   */
  async publishStates(states, gone) {
    const isIndex = (s) => s.device_feature_external_id.endsWith(`:${FEATURE.CONSUMPTION_INDEX}`);
    const queue = [...states.filter(isIndex), ...states.filter((s) => !isIndex(s))];
    while (queue.length > 0) {
      const room = this.room();
      if (room <= 0) {
        this.notes.budget = true;
        this.logger.warn(`smart-me: ${queue.length} values left for the next read (budget)`);
        return;
      }
      const batch = queue.splice(0, room);
      let count = batch.length;
      try {
        const result = await this.gladys.publishChangedStates(batch, {
          heartbeat: STATE_HEARTBEAT,
        });
        count = Number.isInteger(result?.count) ? result.count : batch.length;
      } catch (err) {
        this.logger.warn(`Publishing the smart-me values failed (${err?.name ?? 'Error'})`);
      }
      this.sent.push({ at: this.monotonic(), count });
      if (gone()) return;
    }
  }

  /** The indexes held back: `[{ id, label, direction, from, to, threshold }]`. */
  heldItems() {
    const items = [];
    for (const [id, guard] of this.guards) {
      if (guard.held) {
        const { direction, from, to, threshold } = guard.held;
        items.push({ id, label: this.labels.get(id) ?? 'meter', direction, from, to, threshold });
      }
    }
    return items;
  }

  // --- Configuration screen buttons -------------------------------------------------

  /**
   * "Accept the held index", in two clicks: the first lists the jumps held
   * and takes nothing; a second click within ACCEPT_CONFIRM_WITHIN takes
   * exactly the jumps listed (a value changed since stays held). Each taken
   * value is published at the next read with new values (never a read
   * sooner), bounded by the guard (src/guard.js) to the value shown plus
   * what may come meanwhile. A DROP is never accepted: a glitch taken would
   * count the climb back as consumption; it corrects itself when the
   * register comes back, and a meter really replaced or reset is a device
   * deleted and created again.
   */
  async acceptHeldIndex() {
    const held = this.heldItems();
    const jumps = held.filter((h) => h.direction === 'up');
    const drops = held.length - jumps.length;
    const mono = this.monotonic();
    const pending = this.pendingAccept;
    this.pendingAccept = undefined;
    if (pending && mono - pending.at <= ACCEPT_CONFIRM_WITHIN && pending.session === this.session) {
      const taken = [];
      let changed = 0;
      for (const item of pending.items) {
        const now = jumps.find((h) => h.id === item.id);
        const same =
          now && now.from === item.from && now.to === item.to && now.threshold === item.threshold;
        if (same && this.guards.get(item.id)?.acceptHeld()) {
          taken.push(item);
          this.logger.info('smart-me consumption index jump accepted by the user');
        } else {
          changed += 1;
        }
      }
      return T.accept.done(taken, changed);
    }
    if (jumps.length === 0) {
      return drops > 0 ? T.accept.drop : T.accept.nothing;
    }
    this.pendingAccept = { at: mono, items: jumps, session: this.session };
    return T.accept.list(jumps, ACCEPT_CONFIRM_WITHIN, drops);
  }

  /**
   * The test button: never a read sooner than the pace allows. When a read
   * is due, this click makes it (refused credentials included: one try);
   * otherwise it tells the last one. The next read is scheduled when this
   * read ends, whatever the answer of the button.
   */
  async testConnection() {
    if (!this.session?.client) {
      return T.incomplete;
    }
    if (this.pause && this.now() < this.pause.until) {
      return this.currentStatus()[1];
    }
    const refused = this.isRefused();
    const mono = this.monotonic();
    if (this.busy || this.dueAt(mono) > mono) {
      return refused
        ? T.test.refusedWait(Math.max(0, this.dueAt(mono) - mono))
        : this.describeOutcome();
    }
    const session = this.session;
    const run = this.tick({ retryRefused: refused }).finally(() => {
      if (this.running && session === this.session) this.schedule();
    });
    this.loopRun = run.catch(() => {});
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve(T.test.slow), TEST_ANSWER_WITHIN);
    });
    try {
      return await Promise.race([
        run.then(() =>
          this.isRefused() ? T.refused(this.refusedStatus()) : this.describeOutcome(),
        ),
        late,
      ]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /** The last read in words, and the time to the next one. */
  describeOutcome() {
    const mono = this.monotonic();
    const next = Math.max(0, this.dueAt(mono) - mono);
    const outcome = this.outcome;
    if (!outcome) {
      return T.test.notYet(next);
    }
    const ago = Math.max(0, mono - outcome.at);
    if (outcome.kind === 'ok') {
      return T.test.reading(outcome.count, ago, next);
    }
    return T.test.failed(outcome.err, ago, next);
  }
}

/** A short hash of a date text we cannot read: compared, never kept as such. */
function textHash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function freshNotes() {
  return {
    truncated: false,
    skipped: 0,
    unsupported: 0,
    stale: 0,
    offline: 0,
    undated: 0,
    budget: false,
  };
}
