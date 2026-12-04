// -----------------------------------------------------------------------------
// The fixes of the review r1: the register of the index kept in /data (never
// mixed after a restart or new credentials), the age of a value that cannot
// be known (valueDate null, without a zone, no Date header), a valueDate gone
// back, the dedup kept in /data, `connected` across a stop, the refusal of
// /data and the boot session.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore, refusedTags } from '../src/store.js';
import { ELEC, SINGLE, account, createCloud, raw } from './helpers/fakeCloud.js';
import { CONFIG, D, F, HOUR, INDEX, MINUTE, NOW, created, setup } from './helpers/app.js';
import { createFakeClock } from './helpers/fakeTimers.js';

const statusOf = (s) => s.gladys.fake.connectionStatus;
const reads = (s) => s.cloud.count(/^\/Devices$/);
const elec = (s) => s.cloud.data.devices.find((d) => d.id === ELEC);
const POWER = F(ELEC, 'power');
const OTHER = { username: 'other@example.test', password: 'other' };

/** An index read on the import register, kept in /data, then a restart after `pause` ms. */
async function restartWithoutImport(pause, totalRise) {
  const store = createMemoryStore();
  const cloud = createCloud();
  const devices = created(account(), { index: { value: 17312.5, at: NOW } });
  Object.assign(cloud.data.devices[0], { counterReadingImport: 17312.5, counterReading: 17312.5 });
  const s = await setup({ devices, store, cloud });
  await s.start();
  assert.deepEqual(s.statesOf(INDEX), [17312.5]);
  await s.app.stop();
  assert.ok(
    Object.values(store.data.indexes).some((e) => e.source === 'import'),
    'the register is kept in /data with the guard',
  );
  // smart-me leaves the import register out; its total is higher.
  Object.assign(cloud.data.devices[0], {
    counterReadingImport: null,
    counterReading: 17312.5 + totalRise,
  });
  const again = await setup({ devices, store, cloud, now: NOW + pause });
  await again.start();
  return again;
}

for (const [name, pause, rise] of [
  ['2 min', 2 * MINUTE, 1.5],
  ['24 h', 24 * HOUR, 1000],
]) {
  test(`a restart after ${name} with the import register missing: no index, never the total; then on`, async () => {
    const s = await restartWithoutImport(pause, rise);
    await s.wait(3 * MINUTE);
    assert.deepEqual(s.statesOf(INDEX), [], 'nothing published, nothing counted');
    s.cloud.data.devices[0].counterReadingImport = 17312.9;
    await s.wait(MINUTE);
    assert.deepEqual(s.statesOf(INDEX), [17312.9], 'back on the import register, no jump');
    assert.doesNotMatch(statusOf(s).message.en, /held back/, 'nothing frozen');
    s.cloud.data.devices[0].counterReadingImport = 17313.2;
    await s.wait(MINUTE);
    assert.deepEqual(s.statesOf(INDEX), [17312.9, 17313.2]);
  });
}

test('new credentials with the import register missing at their first read: no index, then on', async () => {
  const cloud = createCloud();
  const s = await setup({ devices: created(), cloud });
  await s.start();
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  Object.assign(cloud.data, OTHER);
  Object.assign(elec(s), { counterReadingImport: null, counterReading: 17314 });
  await s.start(OTHER);
  await s.wait(MINUTE);
  assert.ok(reads(s) >= 2);
  assert.deepEqual(s.statesOf(INDEX), [17312.307], 'never the total');
  elec(s).counterReadingImport = 17312.4;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307, 17312.4]);
});

test('an index decided on the total stays on it: an import register seen later is no jump', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  Object.assign(cloud.data.devices[0], { counterReadingImport: null, counterReading: 17312.307 });
  const devices = created();
  const s = await setup({ devices, store, cloud });
  await s.start();
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  // The import register shows up, lower (the total also counts the export).
  Object.assign(elec(s), { counterReadingImport: 17000.5, counterReading: 17312.4 });
  await s.wait(MINUTE);
  await s.app.stop();
  const again = await setup({ devices, store, cloud, now: NOW + 2 * MINUTE });
  elec(again).counterReading = 17312.6;
  await again.start();
  assert.deepEqual(s.statesOf(INDEX), [17312.307, 17312.4]);
  assert.deepEqual(again.statesOf(INDEX), [17312.6]);
  assert.doesNotMatch(statusOf(again).message.en, /held back/);
  assert.ok(Object.values(store.data.indexes).every((e) => e.source === 'total'));
});

test('valueDate null: the age is unknown, no live value ever (nor after a restart); counters go on', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  elec({ cloud }).valueDate = raw(null);
  const devices = created();
  const s = await setup({ devices, store, cloud });
  await s.start();
  for (let i = 0; i < 30; i += 1) await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(POWER), []);
  assert.deepEqual(s.statesOf(F(ELEC, 'voltage_l1')), []);
  assert.ok(s.statesOf(INDEX).length > 0 && s.statesOf(INDEX).every((v) => v === 17312.307));
  assert.match(
    statusOf(s).message.en,
    /1 meter\(s\) whose values smart-me gives without a readable date/,
  );
  assert.ok(s.statesOf(F(SINGLE, 'power')).length > 0, 'a dated meter goes on');
  await s.app.stop();
  const again = await setup({ devices, store, cloud, now: s.clock.now + MINUTE });
  await again.start();
  await again.wait(MINUTE);
  assert.deepEqual(again.statesOf(POWER), []);
});

test('valueDate without a zone or absent: no live value; the same text is not published again', async () => {
  const cloud = createCloud();
  elec({ cloud }).valueDate = raw('2026-12-04T10:04:00');
  const s = await setup({ devices: created(), cloud });
  await s.start();
  assert.deepEqual(s.statesOf(POWER), []);
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  elec(s).counterReadingImport = 17312.4;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307], 'same date text: the same reading');
  elec(s).valueDate = raw(undefined);
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(POWER), []);
  assert.deepEqual(s.statesOf(INDEX), [17312.307, 17312.4]);
});

test('a valueDate older than the last one seen is never published', async () => {
  const cloud = createCloud();
  const s = await setup({ devices: created(), cloud });
  Object.assign(elec(s), { valueDate: new Date(NOW - MINUTE).toISOString(), activePower: 2 });
  await s.start();
  Object.assign(elec(s), { valueDate: new Date(NOW - 5 * MINUTE).toISOString(), activePower: 0.5 });
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(POWER), [2000]);
  Object.assign(elec(s), { valueDate: new Date(NOW + 30_000).toISOString(), activePower: 0.7 });
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(POWER), [2000, 700]);
});

test('a valueDate far in the future is not kept: it never stops the later ones', async () => {
  const cloud = createCloud();
  const s = await setup({ devices: created(), cloud });
  Object.assign(elec(s), { valueDate: new Date(NOW + 24 * HOUR).toISOString(), activePower: 2 });
  await s.start();
  assert.deepEqual(s.statesOf(POWER), [], 'age unknown');
  elec(s).valueDate = null;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(POWER), [2000]);
});

test('the last valueDate is kept in /data: a restart never publishes the same reading again', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  const devices = created();
  const s = await setup({ devices, store, cloud });
  elec(s).valueDate = new Date(NOW - MINUTE).toISOString();
  await s.start();
  assert.deepEqual(s.statesOf(POWER), [1234]);
  await s.app.stop();
  assert.doesNotMatch(JSON.stringify(store.data), new RegExp(ELEC), 'salted keys only');
  const again = await setup({ devices, store, cloud, now: NOW + MINUTE });
  await again.start();
  await again.wait(MINUTE);
  assert.deepEqual(again.statesOf(POWER), [], 'the same reading: nothing');
  assert.deepEqual(again.statesOf(INDEX), []);
  elec(again).valueDate = null;
  await again.wait(MINUTE);
  assert.deepEqual(again.statesOf(POWER), [1234], 'a new reading goes');
});

test('a device created again while /data is slow: its kept guard and date are dropped when it reads', async () => {
  const store = createMemoryStore();
  const devices = created(account(), { index: { value: 17312.307, at: NOW } });
  const s = await setup({ devices, store });
  await s.start();
  elec(s).counterReadingImport = 5;
  await s.wait(MINUTE);
  await s.app.stop();
  assert.ok(Object.values(store.data.indexes).some((e) => e.guard.held));
  store.slow = true;
  const fresh = created();
  const again = await setup({
    devices: fresh.filter((d) => d.external_id !== D(ELEC)),
    store,
    cloud: s.cloud,
    now: NOW + 2 * MINUTE,
  });
  again.gladys.onDeviceCreated((d) => again.app.onDeviceCreated(d));
  const started = again.app.start(CONFIG);
  for (let i = 0; i < 100 && again.pending.size === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await again.advance(2000);
  await started;
  assert.equal(again.app.memory, 'unreadable');
  await again.gladys.fake.deviceCreated(fresh.find((d) => d.external_id === D(ELEC)));
  const loading = again.app.loading;
  store.slow = false;
  store.release();
  await loading;
  assert.ok(
    Object.values(store.data.indexes).every((e) => !e.guard.held),
    'the old guard is erased',
  );
});

test('connected: a getConfig still running at a stop arms no timer and starts nothing', async () => {
  for (const outcome of ['fails', 'answers']) {
    const s = await setup({ devices: created() });
    let settle;
    const run = s.app.connected(
      () =>
        new Promise((resolve, reject) => {
          settle = () => (outcome === 'fails' ? reject(new Error('late')) : resolve(CONFIG));
        }),
    );
    await s.app.stop();
    settle();
    await run;
    await s.app.idle();
    assert.equal(statusOf(s), null, 'no status after the stop');
    assert.equal(s.app.configTimer, undefined, outcome);
    assert.equal(s.pending.size, 0, outcome);
    await s.wait(HOUR);
    assert.equal(reads(s), 0, outcome);
    assert.equal(s.app.running, false, outcome);
  }
});

test('connected: a stop while the status of a failed getConfig is sent arms no timer', async () => {
  const s = await setup({ devices: created() });
  const send = s.gladys.setConnectionStatus.bind(s.gladys);
  s.gladys.setConnectionStatus = (...args) => {
    s.app.stop();
    return send(...args);
  };
  await s.app.connected(async () => {
    throw new Error('gladys busy');
  });
  await s.app.idle();
  assert.equal(s.app.configTimer, undefined);
  assert.equal(s.pending.size, 0);
  await s.wait(HOUR);
  assert.equal(reads(s), 0);
});

test('the refusal of /data stops only the boot session (white box)', async () => {
  const s = await setup();
  await s.start();
  s.app.session = { client: s.app.session.client, boot: false };
  s.app.refusal = { tags: refusedTags(s.app.salt, s.app.config), at: NOW, status: 401 };
  assert.equal(s.app.isRefused(), false);
  s.app.session.boot = true;
  assert.equal(s.app.isRefused(), true);
});

test('the fake clock fails, never hangs, on a timer without pace', async () => {
  const { timers, advance } = createFakeClock(0);
  const again = () => timers.setTimeout(again, 1);
  again();
  await assert.rejects(advance(MINUTE), /more than 2000 timers/);
});
