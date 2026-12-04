// -----------------------------------------------------------------------------
// The only network access: the official smart-me API (https://api.smart-me.com),
// as its OpenAPI description (api.smart-me.com/swagger/v1/swagger.json) gives
// it:
// - HTTP Basic with the user name and the password of the smart-me account
//   (the `Basic` security scheme of the description);
// - GET /Devices: every device of the account, each with its last values.
// Read-only: nothing else is ever sent (no switch, no action, no POST). One
// request per read, whatever the number of meters. Our own User-Agent
// (`gladys-smart-me/<version>`), never the one of an app.
//
// Bounded: one request at a time, 10 s for the whole answer (the body
// included), 1 MiB at most read into one buffer allocated once, never a
// redirect followed (the password never goes elsewhere).
//
// Each answer comes with the time of smart-me (its `Date` header, when
// readable): the age of the values is measured against that clock, never
// against the clock of Gladys.
//
// Errors carry our own codes, never a text of the cloud, a URL, the user name
// nor the password.
// -----------------------------------------------------------------------------

import { API_BASE, HTTP_TIMEOUT, MAX_BODY_BYTES, USER_AGENT } from '../constants.js';
import { parseDevices } from './model.js';

export class SmartMeError extends Error {
  /**
   * @param {'timeout'|'unreachable'|'http'|'not_found'|'server'|'rate_limited'|'too_large'|
   *   'redirect'|'bad_answer'|'refused'} code
   * `refused`: the device list answered 401 or 403 (the account refused):
   * final, nothing more is sent with these credentials by itself.
   */
  constructor(code, { status, retryAfter } = {}) {
    super(code);
    this.name = 'SmartMeError';
    this.code = code;
    this.status = status;
    /** ms, from a Retry-After header (429, 503), when given. */
    this.retryAfter = retryAfter;
  }

  get final() {
    return this.code === 'refused';
  }
}

/** A network failure (while connecting or while reading the body), in our words. */
function networkError(err) {
  if (err instanceof SmartMeError) {
    return err;
  }
  const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
  return new SmartMeError(timeout ? 'timeout' : 'unreachable');
}

/**
 * The body, up to `limit` bytes, copied into a single buffer allocated once
 * (no list of chunks, no concatenation): a longer one is not an answer, and
 * it is cut as soon as it passes the limit, never read to its end.
 */
export async function readBounded(response, limit) {
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(limit);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (size + value.byteLength > limit) {
        throw new SmartMeError('too_large');
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }
  return new TextDecoder('utf-8').decode(buffer.subarray(0, size));
}

/** The body of an answer we do not read: let go. */
const drop = async (response) => {
  try {
    await response.body?.cancel?.();
  } catch {
    // Nothing to do: the answer is refused anyway.
  }
};

/** An HTTP date header -> ms, undefined when absent or odd. */
export function dateOf(response) {
  const raw = response.headers?.get?.('date');
  if (typeof raw !== 'string' || raw.length > 64) {
    return undefined;
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? at : undefined;
}

/** Retry-After in seconds (or an HTTP date, against the Date of the answer) -> ms. */
function retryAfterOf(response) {
  const raw = response.headers?.get?.('retry-after');
  if (typeof raw !== 'string' || raw.length > 64) {
    return undefined;
  }
  if (/^\d{1,9}$/.test(raw.trim())) {
    return Number(raw.trim()) * 1000;
  }
  const at = Date.parse(raw);
  const now = dateOf(response);
  // A date without the clock of the cloud to compare: not used (the default pause applies).
  return Number.isFinite(at) && now !== undefined ? Math.max(0, at - now) : undefined;
}

/** JSON without the keys that could reach a prototype. */
export function parseJson(text) {
  try {
    return JSON.parse(text, (key, value) =>
      key === '__proto__' || key === 'constructor' || key === 'prototype' ? undefined : value,
    );
  } catch {
    throw new SmartMeError('bad_answer');
  }
}

export class SmartMeClient {
  constructor({
    username,
    password,
    fetchImpl = (...args) => globalThis.fetch(...args),
    timeout = HTTP_TIMEOUT,
  }) {
    // Not enumerable: never in a JSON nor in an inspection of the client.
    Object.defineProperty(this, 'authorization', {
      value: `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`,
      enumerable: false,
    });
    this.fetch = fetchImpl;
    this.timeout = timeout;
    /** Requests one after the other, never two at once. */
    this.queue = Promise.resolve();
  }

  /**
   * One authenticated GET: `{ json, date }` for a 2xx answer (`json` null for
   * an empty body), a SmartMeError otherwise.
   */
  get(path) {
    const run = async () => {
      try {
        const response = await this.fetch(`${API_BASE}${path}`, {
          method: 'GET',
          headers: {
            authorization: this.authorization,
            accept: 'application/json',
            'user-agent': USER_AGENT,
          },
          // A redirect is never followed: the password stays on this host.
          redirect: 'manual',
          // The whole answer, the body included, within the timeout.
          signal: AbortSignal.timeout(this.timeout),
        });
        const status = response.status;
        // 429 and every 5xx: the request may have been counted; a pause.
        if (status === 429 || status >= 500) {
          await drop(response);
          throw new SmartMeError(status === 429 ? 'rate_limited' : 'server', {
            status,
            retryAfter: retryAfterOf(response),
          });
        }
        if (status >= 300 && status < 400) {
          await drop(response);
          throw new SmartMeError('redirect', { status });
        }
        if (status === 401 || status === 403) {
          await drop(response);
          throw new SmartMeError('refused', { status });
        }
        if (status === 404) {
          await drop(response);
          throw new SmartMeError('not_found', { status });
        }
        if (status < 200 || status >= 300) {
          await drop(response);
          throw new SmartMeError('http', { status });
        }
        const text = await readBounded(response, MAX_BODY_BYTES);
        return { json: text.trim() === '' ? null : parseJson(text), date: dateOf(response) };
      } catch (err) {
        throw networkError(err);
      }
    };
    const job = this.queue.then(run, run);
    this.queue = job.catch(() => {});
    return job;
  }

  /**
   * The devices of the account with their values: `{ list, date }`, `list`
   * as parseDevices gives it. A 401 or a 403 is the account refused
   * (`refused`, final): this is the only route the integration calls.
   */
  async readDevices() {
    const answer = await this.get('/Devices');
    const list = parseDevices(answer.json);
    if (!list) {
      throw new SmartMeError('bad_answer');
    }
    return { list, date: answer.date };
  }
}
