// -----------------------------------------------------------------------------
// The state kept in /data (the only writable place of the container), so that
// a restart never reads the cloud before its time, never sends refused
// credentials again by itself and never forgets an index held back:
// - `salt`: random, for the tags and keys below;
// - `lastAttemptAt`: the time of the last read (written before the read);
// - `pause`: the end of a pause asked by the cloud (429, 5xx);
// - `refused`: two tags of 8 bits each (HMAC with the salt, two different
//   labels) of the credentials smart-me refused, erased at the first answer
//   that accepts credentials. Never any tag of credentials that worked, and
//   never more than 16 bits (a short password must not be found back by brute
//   force from /data);
// - `indexes`: by a salted key of the index feature, the guard (reference
//   and value held) and its `source`, the register it reads ('import' or
//   'total'), decided once;
// - `seen`: by a salted key of the meter, the last `valueDate` seen (`at`,
//   ms, or `text`, a short hash of a date that cannot be read) and the time
//   it changed (`changedAt`): the same reading is never published again
//   after a restart.
// Never a password, a user name, a serial number nor a device id. A small
// JSON file written through a temporary file and a rename (0600), one save
// after the other.
//
// `load()` is asynchronous and says what it found: no file is an empty
// state; a file that exists but cannot be read (EACCES, EIO, EISDIR, a
// truncated JSON, more than 1 MiB) is NOT one (`ok: false`): the app then
// never overwrites it and sends no index until it reads.
// -----------------------------------------------------------------------------

import { createHmac } from 'node:crypto';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { MAX_STATE_BYTES } from './constants.js';

export const DEFAULT_STATE_FILE = '/data/smart-me-state.json';

const isPlain = (data) => Boolean(data) && typeof data === 'object' && !Array.isArray(data);

/** What a read of /data gives: `{ ok: true, data }` or `{ ok: false, code }`. */
export function parseState(text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_STATE_BYTES) {
    return { ok: false, code: 'too_large' };
  }
  try {
    const data = JSON.parse(text);
    return isPlain(data) ? { ok: true, data } : { ok: false, code: 'not_state' };
  } catch {
    return { ok: false, code: 'not_state' };
  }
}

/** An error of the file system in a short code of ours (never a path). */
const codeOf = (err) =>
  typeof err?.code === 'string' && /^[A-Z_]{1,20}$/.test(err.code) ? err.code : 'not_state';

/**
 * `fs` is injectable (tests: EACCES, EIO, a slow read) without touching the
 * permissions of a real file.
 */
export function createFileStore(
  file = DEFAULT_STATE_FILE,
  fs = { readFile, rename, stat, writeFile },
) {
  /** The saves one after the other: two never share the temporary file. */
  let queue = Promise.resolve();
  const write = async (data) => {
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, file);
  };
  return {
    async load() {
      try {
        const info = await fs.stat(file);
        if (info.isDirectory?.()) {
          return { ok: false, code: 'EISDIR' };
        }
        if (info.size > MAX_STATE_BYTES) {
          return { ok: false, code: 'too_large' };
        }
        return parseState(await fs.readFile(file, 'utf8'));
      } catch (err) {
        // No file yet (first start): an empty state. Anything else is not.
        if (err?.code === 'ENOENT') {
          return { ok: true, data: {} };
        }
        return { ok: false, code: codeOf(err) };
      }
    },
    save(data) {
      const job = queue.then(
        () => write(data),
        () => write(data),
      );
      queue = job.catch(() => {});
      return job;
    },
  };
}

/**
 * The same in memory (tests): `broken` makes load fail, `failSave` makes save
 * fail, `slow` holds the loads until `release()`.
 */
export function createMemoryStore(initial = {}) {
  let data = structuredClone(initial);
  const store = {
    broken: false,
    failSave: false,
    slow: false,
    held: [],
    saves: 0,
    loads: 0,
    async load() {
      store.loads += 1;
      if (store.slow) {
        await new Promise((resolve) => store.held.push(resolve));
      }
      return store.broken ? { ok: false, code: 'EIO' } : { ok: true, data: structuredClone(data) };
    },
    release() {
      const held = store.held;
      store.held = [];
      for (const resolve of held) resolve();
    },
    async save(next) {
      if (store.failSave) {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      }
      store.saves += 1;
      data = structuredClone(next);
    },
    get data() {
      return data;
    },
  };
  return store;
}

const hmac = (salt, label, parts) =>
  createHmac('sha256', salt)
    .update(JSON.stringify([label, ...parts]))
    .digest();

/**
 * The two tags of refused credentials: 8 bits each, under two labels. Two
 * different credentials share both once in 65,536: a restart then keeps them
 * stopped until the test button or a save of other credentials (in the
 * process, other credentials are always tried: src/app.js compares the
 * values themselves).
 */
export const refusedTags = (salt, config) => [
  hmac(salt, 'refused-a', [config.username, config.password])[0],
  hmac(salt, 'refused-b', [config.username, config.password])[0],
];

/** The key of the last `valueDate` of a meter in /data: salted, never the meter id itself. */
export const seenKey = (salt, meterId) =>
  hmac(salt, 'seen', [meterId]).toString('hex').slice(0, 32);

/** The key of an index feature in /data: salted, never the device id itself. */
export const indexKey = (salt, featureId) =>
  hmac(salt, 'index', [featureId]).toString('hex').slice(0, 32);
