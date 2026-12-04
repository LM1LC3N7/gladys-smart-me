// -----------------------------------------------------------------------------
// The app on a REAL moving clock (performance.now, Date.now, setTimeout) and a
// real local HTTP server playing the smart-me API: the reads really start, at
// 0, the interval and twice the interval, with a bounded number of timers.
// The time is sped up 20 times (a minute of the interval is 3 s) but it is
// the real clock: it moves between any two reads of it.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { SmartMeApp } from '../src/app.js';
import { API_BASE, POLL_DEFAULT_MIN } from '../src/constants.js';
import { SmartMeClient } from '../src/smartme/client.js';
import { createMemoryStore } from '../src/store.js';
import { PASSWORD, USERNAME, account } from './helpers/fakeCloud.js';

const SPEED = 20;
const POLL_INTERVAL = POLL_DEFAULT_MIN * 60_000;

test('real clock: reads at 0, the interval and twice the interval; timers bounded', async (t) => {
  const data = account();
  const reads = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let body;
    if (url.pathname === '/Devices') {
      reads.push(performance.now() * SPEED);
      const at = new Date().toISOString();
      body = data.devices.map((d) => ({ ...d, valueDate: at }));
    }
    res.writeHead(body ? 200 : 404, {
      'content-type': 'application/json',
      date: new Date().toUTCString(),
    });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  let timersSet = 0;
  const timers = {
    setTimeout(fn, ms) {
      timersSet += 1;
      return setTimeout(fn, Math.max(0, ms) / SPEED);
    },
    clearTimeout: (id) => clearTimeout(id),
  };
  const config = { username: USERNAME, password: PASSWORD };
  const fetchImpl = (url, init) =>
    fetch(String(url).replace(API_BASE, `http://127.0.0.1:${port}`), init);
  const gladys = createFakeGladys({ selector: 'smart-me', config });
  await gladys.connect();
  const quiet = () => {};
  const app = new SmartMeApp({
    gladys,
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    now: () => Date.now() * SPEED,
    monotonic: () => performance.now() * SPEED,
    timers,
    store: createMemoryStore(),
    clientFactory: (options) => new SmartMeClient({ ...options, fetchImpl }),
  });
  // Cleaned whatever happens: never a live timer or server after the test.
  t.after(async () => {
    await app.stop();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const started = performance.now() * SPEED;
  await app.start(config);
  const deadline = started + POLL_INTERVAL;
  while (reads.length === 0 && performance.now() * SPEED < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const until = (reads[0] ?? started) + 2.5 * POLL_INTERVAL;
  while (performance.now() * SPEED < until) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await app.stop();
  const at = reads.map((r) => Math.round(r - started));
  assert.equal(reads.length, 3, `reads at ${at}`);
  assert.ok(reads[0] - started < POLL_INTERVAL / 2, `the first read at once: ${at}`);
  for (let i = 1; i < reads.length; i += 1) {
    const gap = reads[i] - reads[i - 1];
    assert.ok(gap >= 0.9 * POLL_INTERVAL, `never sooner than the interval: ${at}`);
    assert.ok(gap < 1.5 * POLL_INTERVAL, `on time: ${at}`);
  }
  assert.ok(timersSet <= 12, `${timersSet} timers`);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});
