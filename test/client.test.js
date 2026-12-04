// -----------------------------------------------------------------------------
// The client: HTTP Basic, the codes of the answers, bounded bodies, no
// redirect, no secret in an error, one request at a time.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmartMeClient, parseJson, readBounded } from '../src/smartme/client.js';
import { PASSWORD, USERNAME, createCloud, response } from './helpers/fakeCloud.js';

const client = (cloud) =>
  new SmartMeClient({ username: USERNAME, password: PASSWORD, fetchImpl: cloud.fetch });
const failure = (cloud) =>
  client(cloud)
    .readDevices()
    .catch((e) => e);

test('HTTP Basic with the user name and the password (a colon in the password kept)', async () => {
  const cloud = createCloud();
  const { list, date } = await client(cloud).readDevices();
  assert.equal(list.meters.length, 2);
  assert.equal(list.unsupported, 1);
  assert.ok(Number.isFinite(date));
  const header = cloud.calls[0].init.headers.authorization;
  assert.equal(
    Buffer.from(header.replace('Basic ', ''), 'base64').toString(),
    `${USERNAME}:${PASSWORD}`,
  );
  assert.equal(cloud.calls[0].init.headers.accept, 'application/json');
});

test('401 and 403 on /Devices are a refusal; the password never enumerable nor in an error', async () => {
  const c = client(createCloud());
  assert.ok(!JSON.stringify(c).includes('Basic'));
  const cloud = createCloud();
  cloud.data.password = 'x';
  let err = await failure(cloud);
  assert.equal(err.code, 'refused');
  assert.equal(err.status, 401);
  assert.ok(err.final);
  assert.ok(!String(err.message).includes(PASSWORD) && !String(err.stack).includes(PASSWORD));
  cloud.override = () => response(403, 'no');
  err = await failure(cloud);
  assert.equal(err.code, 'refused');
  assert.equal(err.status, 403);
});

test('429 and 5xx carry Retry-After; a redirect is never followed; 404 and 400 are no refusal', async () => {
  const cloud = createCloud();
  cloud.override = () => response(429, '', { 'retry-after': '120' });
  let err = await failure(cloud);
  assert.equal(err.code, 'rate_limited');
  assert.equal(err.retryAfter, 120_000);
  cloud.override = () =>
    response(503, '', {
      'retry-after': 'Fri, 04 Dec 2026 10:10:00 GMT',
      date: 'Fri, 04 Dec 2026 10:05:00 GMT',
    });
  err = await failure(cloud);
  assert.equal(err.code, 'server');
  assert.equal(err.retryAfter, 5 * 60_000, 'against the clock of the cloud');
  cloud.override = () => new Response('', { status: 302, headers: { location: 'https://x' } });
  err = await failure(cloud);
  assert.equal(err.code, 'redirect');
  assert.equal(cloud.calls.at(-1).init.redirect, 'manual');
  cloud.override = () => response(404, '');
  assert.equal((await failure(cloud)).code, 'not_found');
  cloud.override = () => response(400, '');
  err = await failure(cloud);
  assert.equal(err.code, 'http');
  assert.ok(!err.final);
});

test('a body too large is cut; a non-JSON or cut body is a bad answer', async () => {
  const cloud = createCloud();
  cloud.override = () => response(200, 'x'.repeat(1100 * 1024));
  assert.equal((await failure(cloud)).code, 'too_large');
  cloud.override = () => response(200, '<html>');
  assert.equal((await failure(cloud)).code, 'bad_answer');
  cloud.override = () => response(200, '[{"id":"6f0d2a1c-');
  assert.equal((await failure(cloud)).code, 'bad_answer');
  cloud.override = () => response(200, { devices: [] });
  assert.equal((await failure(cloud)).code, 'bad_answer');
  cloud.override = () => response(200, '');
  assert.equal((await failure(cloud)).code, 'bad_answer');
});

test('a timeout and a network error in our words', async () => {
  const cloud = createCloud();
  cloud.override = () => 'timeout';
  assert.equal((await failure(cloud)).code, 'timeout');
  const failing = new SmartMeClient({
    username: USERNAME,
    password: PASSWORD,
    fetchImpl: async () => {
      throw new TypeError(`fetch failed ${PASSWORD}`);
    },
  });
  const err = await failing.readDevices().catch((e) => e);
  assert.equal(err.code, 'unreachable');
  assert.ok(!err.message.includes(PASSWORD));
});

test('a body that never ends is cut by the timeout', async (t) => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('['));
    },
  });
  const c = new SmartMeClient({
    username: USERNAME,
    password: PASSWORD,
    timeout: 50,
    fetchImpl: async (url, init) =>
      new Response(
        body.pipeThrough(
          new TransformStream({
            start(controller) {
              init.signal.addEventListener('abort', () => controller.error(init.signal.reason));
            },
          }),
        ),
        { status: 200 },
      ),
  });
  // AbortSignal.timeout does not keep the event loop alive (Node 22): this does.
  const keepAlive = setTimeout(() => {}, 5000);
  t.after(() => clearTimeout(keepAlive));
  const err = await c.readDevices().catch((e) => e);
  assert.equal(err.code, 'timeout');
});

test('one request at a time', async () => {
  const cloud = createCloud();
  let running = 0;
  let most = 0;
  const inner = cloud.fetch;
  cloud.fetch = async (...args) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setImmediate(resolve));
    try {
      return await inner(...args);
    } finally {
      running -= 1;
    }
  };
  const c = client(cloud);
  await Promise.all([c.readDevices(), c.readDevices(), c.readDevices()]);
  assert.equal(most, 1);
});

test('parseJson drops the keys that could reach a prototype', () => {
  const parsed = parseJson('{"__proto__":{"x":1},"constructor":2,"a":3}');
  assert.equal(parsed.a, 3);
  assert.equal({}.x, undefined);
  assert.ok(!Object.hasOwn(parsed, 'constructor'));
});

test('readBounded reads into one buffer, up to the limit', async () => {
  const text = await readBounded(new Response('héllo'), 16);
  assert.equal(text, 'héllo');
  await assert.rejects(readBounded(new Response('x'.repeat(17)), 16), { code: 'too_large' });
});
