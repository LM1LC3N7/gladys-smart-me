// -----------------------------------------------------------------------------
// The integration against the fake Gladys and the fake smart-me API: devices,
// values, the index and its guard, freshness, the pace, the refusal, the
// pauses, late answers, /data unreadable or slow, the configuration retried.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusedTags } from '../src/store.js';
import { createMemoryStore } from '../src/store.js';
import {
  ELEC,
  PASSWORD,
  SINGLE,
  USERNAME,
  WATER,
  account,
  createCloud,
  response,
} from './helpers/fakeCloud.js';
import { CONFIG, D, F, HOUR, INDEX, MINUTE, NOW, created, setup } from './helpers/app.js';

const statusOf = (s) => s.gladys.fake.connectionStatus;
const reads = (s) => s.cloud.count(/^\/Devices$/);
const elec = (s) => s.cloud.data.devices.find((d) => d.id === ELEC);
const setIndex = (s, kwh) => {
  elec(s).counterReadingImport = kwh;
  elec(s).counterReading = kwh;
};

test('first read: one device per electricity meter in Discovery, no value before creation', async () => {
  const s = await setup();
  await s.start();
  const devices = s.gladys.fake.discoveredDevices;
  assert.deepEqual(
    devices.map((d) => d.external_id),
    [D(ELEC), D(SINGLE)],
  );
  const types = devices[0].features.map((f) => `${f.category}/${f.type}/${f.unit ?? ''}`);
  assert.deepEqual(types, [
    'energy-sensor/power/watt',
    'energy-sensor/index/kilowatt-hour',
    'unknown/decimal/',
    'unknown/decimal/',
    'unknown/decimal/',
    'unknown/decimal/',
    'unknown/decimal/',
    'unknown/decimal/',
    'energy-sensor/voltage/volt',
    'energy-sensor/voltage/volt',
    'energy-sensor/voltage/volt',
  ]);
  assert.equal(devices[0].name, 'Wohnung');
  assert.equal(devices[1].name, 'smart-me meter 4321');
  for (const device of devices) {
    assert.ok(device.name.length <= 30);
    for (const feature of device.features) {
      assert.ok(feature.name.length <= 30, feature.name);
      assert.equal(feature.read_only, true);
      assert.ok(!('supported_options' in feature));
    }
  }
  // The serial number is never shown whole.
  assert.doesNotMatch(JSON.stringify(devices), /123456789|987654321/);
  assert.equal(statusOf(s).connected, true);
  assert.match(statusOf(s).message.en, /2 meter\(s\)/);
  assert.match(statusOf(s).message.en, /1 device\(s\) of a kind/);
  assert.match(statusOf(s).message.en, /Discover/);
  assert.equal(s.gladys.fake.states.length, 0);
  assert.equal(s.cloud.calls.length, 1, 'one request for the whole account');
});

test('created devices: the values in W, V and kWh, whatever the unit smart-me uses', async () => {
  const s = await setup({ devices: created() });
  await s.start();
  assert.deepEqual(s.statesOf(F(ELEC, 'power')), [1234]);
  assert.deepEqual(s.statesOf(F(ELEC, 'power_l1')), [500]);
  assert.deepEqual(s.statesOf(F(ELEC, 'voltage_l3')), [231]);
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  assert.deepEqual(s.statesOf(F(ELEC, 'consumption_t1')), [10000.1]);
  assert.deepEqual(s.statesOf(F(ELEC, 'injection_index')), [1.15]);
  assert.deepEqual(s.statesOf(F(SINGLE, 'power')), [45]);
  assert.deepEqual(s.statesOf(F(SINGLE, 'consumption_index')), [12.345]);
  assert.equal(
    s.gladys.fake.states.filter((x) => x.device_feature_external_id.includes(WATER)).length,
    0,
  );
  assert.doesNotMatch(statusOf(s).message.en, /Discover/);
});

test('an unknown unit or a text is never a value (never 0)', async () => {
  const cloud = createCloud();
  const d = cloud.data.devices[0];
  d.activePowerUnit = 'VA';
  d.counterReadingUnit = null;
  d.voltageL1 = '230';
  d.voltageL2 = 0;
  const s = await setup({ cloud, devices: created() });
  await s.start();
  for (const key of [
    'power',
    'power_l1',
    'consumption_index',
    'consumption_t1',
    'voltage_l1',
    'voltage_l2',
  ]) {
    assert.deepEqual(s.statesOf(F(ELEC, key)), [], key);
  }
  assert.deepEqual(s.statesOf(F(ELEC, 'voltage_l3')), [231]);
});

test('one read per interval; nothing sooner', async () => {
  const s = await setup({ devices: created() });
  await s.start();
  assert.equal(reads(s), 1);
  await s.wait(30_000);
  assert.equal(reads(s), 1, 'never sooner than the interval');
  await s.wait(30_000);
  assert.equal(reads(s), 2);
});

test('a reconnection, a save of the form or the Discover tab never read sooner', async () => {
  const s = await setup({ devices: created() });
  await s.start();
  const discovered = s.gladys.fake.discoveredDevices;
  await s.start();
  await s.app.scan();
  await s.start(CONFIG);
  await s.wait(10_000);
  assert.equal(reads(s), 1);
  assert.deepEqual(s.gladys.fake.discoveredDevices, discovered);
  assert.equal(statusOf(s).connected, true);
});

test('a restart of the container never reads sooner: the attempt is kept in /data', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  const s = await setup({ store, cloud });
  await s.start();
  await s.app.stop();
  assert.equal(store.data.lastAttemptAt, NOW);
  const again = await setup({ store, cloud, now: NOW + 20_000 });
  await again.start();
  assert.equal(cloud.calls.length, 1);
  await again.wait(40_000);
  assert.equal(cloud.calls.length, 2);
});

test('the same valueDate twice is not published again; a stale meter keeps only its counters', async () => {
  const cloud = createCloud();
  const s = await setup({ cloud, devices: created() });
  elec(s).valueDate = new Date(NOW - 20 * MINUTE).toISOString();
  await s.start();
  assert.deepEqual(s.statesOf(F(ELEC, 'power')), [], 'stale: no live value');
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  assert.match(statusOf(s).message.en, /more than 15 minutes old/);
  setIndex(s, 17312.4);
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307], 'same valueDate: nothing new');
  elec(s).valueDate = new Date(NOW - 3 * HOUR).toISOString();
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307], 'older than 2 h: nothing');
  assert.match(statusOf(s).message.en, /silent for more than 2 hours/);
  elec(s).valueDate = null;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307, 17312.4]);
  assert.deepEqual(s.statesOf(F(ELEC, 'power')), [1234]);
});

test('a disabled device sends nothing; without a Date header the age is unknown: no live value', async () => {
  const cloud = createCloud();
  cloud.data.devices[1].isEnabled = false;
  cloud.data.devices[0].valueDate = new Date(NOW - 5 * HOUR).toISOString();
  const s = await setup({ cloud, devices: created() });
  cloud.override = (path, init) => {
    const answer = cloud.answer(new URL(`https://api.smart-me.com${path}`), init);
    return answer.text().then((body) => new Response(body, { status: answer.status }));
  };
  await s.start();
  assert.deepEqual(s.statesOf(F(SINGLE, 'power')), []);
  assert.deepEqual(s.statesOf(F(SINGLE, 'consumption_index')), [], 'disabled: no counter either');
  // A value 5 h old that the missing Date header would make look fresh.
  assert.deepEqual(s.statesOf(F(ELEC, 'power')), [], 'age unknown: no live value');
  assert.deepEqual(s.statesOf(INDEX), [17312.307], 'the counters go on');
  assert.match(statusOf(s).message.en, /without a readable date/);
});

test('the index: never 0, a jump held until two clicks, then exactly that value', async () => {
  const s = await setup({ devices: created(account(), { index: { value: 17312.307, at: NOW } }) });
  setIndex(s, 0);
  await s.start();
  assert.deepEqual(s.statesOf(INDEX), [], 'never 0');
  setIndex(s, 22312.307);
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  assert.match(statusOf(s).message.en, /held back.*17312\.307 -> 22312\.307 kWh/);
  for (let i = 0; i < 60; i += 1) await s.wait(MINUTE);
  assert.ok(
    s.statesOf(INDEX).every((v) => v === 17312.307),
    'never confirmed by time',
  );
  const first = await s.app.acceptHeldIndex();
  assert.match(first.en, /Nothing accepted yet/);
  await s.wait(MINUTE);
  assert.ok(s.statesOf(INDEX).every((v) => v === 17312.307));
  const second = await s.app.acceptHeldIndex();
  assert.match(second.en, /Accepted: Wohnung: 17312\.307 -> 22312\.307/);
  await s.wait(MINUTE);
  assert.equal(s.statesOf(INDEX).at(-1), 22312.307);
  assert.doesNotMatch(statusOf(s).message.en, /held back/);
});

test('a drop is held and never accepted; it ends when the register comes back', async () => {
  const s = await setup({ devices: created(account(), { index: { value: 17312.307, at: NOW } }) });
  setIndex(s, 10);
  await s.start();
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  assert.match(statusOf(s).message.en, /a drop: never accepted/);
  const answer = await s.app.acceptHeldIndex();
  assert.match(answer.en, /never accepted/);
  setIndex(s, 17312.4);
  await s.wait(MINUTE);
  assert.equal(s.statesOf(INDEX).at(-1), 17312.4);
  assert.doesNotMatch(statusOf(s).message.en, /held back/);
});

test('the import register is the index once seen: never back to the total', async () => {
  const s = await setup({ devices: created() });
  await s.start();
  elec(s).counterReading = 17000.5;
  elec(s).counterReadingImport = 17312.5;
  await s.wait(MINUTE);
  delete elec(s).counterReadingImport;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307, 17312.5]);
});

test('the tariff and export registers never go down', async () => {
  const s = await setup({ devices: created() });
  await s.start();
  elec(s).counterReadingT1 = 9000;
  elec(s).counterReadingExport = 1.2;
  await s.wait(MINUTE);
  elec(s).counterReadingT1 = 10000.2;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(F(ELEC, 'consumption_t1')), [10000.1, 10000.2]);
  assert.deepEqual(s.statesOf(F(ELEC, 'injection_index')), [1.15, 1.2]);
});

test('a held index survives a restart; a save of the form accepts nothing', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  cloud.data.devices[0].counterReadingImport = 22312.307;
  const devices = created(account(), { index: { value: 17312.307, at: NOW } });
  const s = await setup({ devices, store, cloud });
  await s.start();
  await s.start(CONFIG);
  await s.app.stop();
  const held = Object.values(store.data.indexes).filter((e) => e.guard.held);
  assert.equal(held.length, 1);
  // Never the device id in /data: the keys are salted.
  assert.doesNotMatch(JSON.stringify(store.data), new RegExp(ELEC));
  const again = await setup({ devices, store, cloud, now: NOW + 10 * MINUTE });
  await again.start();
  await again.wait(MINUTE);
  assert.ok(again.statesOf(INDEX).every((v) => v === 17312.307));
  assert.match(statusOf(again).message.en, /held back/);
});

test('refused credentials: final, two 8-bit tags in /data, no new try by itself', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  cloud.data.password = 'other';
  const s = await setup({ store, cloud });
  await s.start();
  assert.equal(statusOf(s).connected, false);
  assert.match(statusOf(s).message.en, /refused the login \(HTTP 401\)/);
  assert.deepEqual(Object.keys(store.data.refused).sort(), ['at', 'status', 'tags']);
  assert.equal(store.data.refused.tags.length, 2);
  assert.ok(store.data.refused.tags.every((t) => Number.isInteger(t) && t >= 0 && t <= 255));
  await s.wait(6 * HOUR);
  assert.equal(cloud.calls.length, 1, 'never tried again by itself');
  await s.app.stop();
  const again = await setup({ store, cloud, now: NOW + 7 * HOUR });
  await again.start();
  await again.wait(HOUR);
  assert.equal(cloud.calls.length, 1, 'nor after a restart');
  assert.match(statusOf(again).message.en, /refused the login/);
  // The test button: one try (the interval has passed), still refused.
  const answer = await again.app.testConnection();
  assert.match(answer.en, /refused the login/);
  assert.equal(cloud.calls.length, 2);
  cloud.data.password = PASSWORD;
  const soon = await again.app.testConnection();
  assert.match(soon.en, /One more try is possible in/);
  await again.advance(MINUTE);
  const ok = await again.app.testConnection();
  assert.match(ok.en, /Read now: 2 meter\(s\)/);
  assert.equal(store.data.refused, null, 'erased at the first success');
  await again.wait(MINUTE);
  assert.equal(cloud.calls.length, 4, 'reads go on');
});

test('new credentials are always tried, even with the same tags; saved back too', async () => {
  const salt = 'a'.repeat(64);
  const tagsOf = (password) => refusedTags(salt, { username: USERNAME, password });
  const [a, b] = tagsOf('wrong');
  let twin;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const [x, y] = tagsOf(`twin${i}`);
    if (x === a && y === b) twin = `twin${i}`;
  }
  assert.ok(twin, 'a password with the same tags');
  const store = createMemoryStore({ salt });
  const cloud = createCloud();
  const s = await setup({ store, cloud, config: { username: USERNAME, password: 'wrong' } });
  await s.start();
  assert.equal(cloud.calls.length, 1);
  await s.start({ username: USERNAME, password: twin });
  await s.wait(MINUTE);
  assert.equal(cloud.calls.length, 2, 'the twin is tried');
  await s.start({ username: USERNAME, password: 'wrong' });
  await s.wait(MINUTE);
  assert.equal(cloud.calls.length, 3, 'saved back: tried once more');
  await s.wait(HOUR);
  assert.equal(cloud.calls.length, 3);
  await s.start(CONFIG);
  await s.wait(MINUTE);
  assert.equal(statusOf(s).connected, true);
  assert.equal(store.data.refused, null);
});

test('after a restart, other credentials than the refused ones are tried', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  const s = await setup({ store, cloud, config: { username: USERNAME, password: 'wrong' } });
  await s.start();
  await s.app.stop();
  const again = await setup({ store, cloud, now: NOW + HOUR });
  await again.start();
  assert.equal(cloud.calls.length, 2);
  assert.equal(statusOf(again).connected, true);
});

test('/data never holds the password, the user name, a serial nor a device id; logs neither', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  cloud.data.password = 'other';
  const s = await setup({ store, cloud, devices: created() });
  await s.start();
  cloud.data.password = PASSWORD;
  await s.start({ ...CONFIG, poll_minutes: 1 });
  await s.wait(MINUTE);
  const text = JSON.stringify(store.data);
  for (const secret of [PASSWORD, USERNAME, '123456789', ELEC, SINGLE]) {
    assert.ok(!text.includes(secret), secret);
  }
  const status = JSON.stringify(statusOf(s));
  for (const line of [...s.lines, status]) {
    assert.ok(
      !line.includes(PASSWORD) && !line.includes(USERNAME) && !line.includes('123456789'),
      line,
    );
  }
});

test('429: a pause kept in /data, Retry-After bounded, no request meanwhile', async () => {
  const store = createMemoryStore();
  const cloud = createCloud();
  cloud.override = () => response(429, 'slow down', { 'retry-after': '999999' });
  const s = await setup({ store, cloud });
  await s.start();
  assert.match(statusOf(s).message.en, /asks to wait \(too many requests\).*6 h/);
  assert.equal(store.data.pause.until, NOW + 6 * HOUR);
  cloud.override = () => undefined;
  await s.wait(5 * HOUR);
  assert.equal(cloud.calls.length, 1);
  await s.app.stop();
  const again = await setup({ store, cloud, now: NOW + 5 * HOUR });
  await again.start();
  assert.equal(cloud.calls.length, 1);
  assert.match(await again.app.testConnection().then((t) => t.en), /asks to wait/);
  await again.wait(HOUR + MINUTE);
  assert.ok(cloud.calls.length > 1);
  assert.equal(statusOf(again).connected, true);
});

test('5xx: a pause doubled from 1 min; a wall clock set back never makes it longer than 6 h', async () => {
  const cloud = createCloud();
  cloud.override = () => response(503, '');
  const s = await setup({ cloud });
  await s.start();
  assert.match(statusOf(s).message.en, /error of the cloud 503.*1 min/);
  await s.wait(MINUTE);
  assert.match(statusOf(s).message.en, /2 min/);
  assert.equal(cloud.calls.length, 2);
  s.app.now = () => s.clock.now - 24 * HOUR;
  assert.ok(s.app.pauseLeft() <= 6 * HOUR);
});

test('a network failure: retries doubled from the interval', async () => {
  const cloud = createCloud();
  cloud.override = () => 'timeout';
  const s = await setup({ cloud });
  await s.start();
  assert.match(statusOf(s).message.en, /could not be read \(no answer\): new try in 1 min/);
  await s.wait(MINUTE);
  assert.match(statusOf(s).message.en, /new try in 2 min/);
  assert.equal(cloud.calls.length, 2);
});

test('a late answer of a former account publishes nothing and sets no status', async () => {
  const cloud = createCloud();
  const s = await setup({ cloud, devices: created() });
  cloud.hold = true;
  const first = s.app.start(CONFIG);
  await s.advance(0);
  await first;
  await s.app.start({ username: 'other@example.test', password: 'x' });
  const statuses = s.gladys.fake.connectionStatus;
  cloud.hold = false;
  cloud.release();
  await s.app.idle();
  assert.deepEqual(s.gladys.fake.states, []);
  assert.deepEqual(s.gladys.fake.connectionStatus, statuses);
});

test('a created device never loses a feature in Discovery', async () => {
  const devices = created();
  const cloud = createCloud();
  delete cloud.data.devices[0].counterReadingExport;
  delete cloud.data.devices[0].activePowerL3;
  const s = await setup({ cloud, devices });
  await s.start();
  const device = s.gladys.fake.discoveredDevices.find((d) => d.external_id === D(ELEC));
  const keys = device.features.map((f) => f.external_id.split(':').at(-1));
  assert.ok(keys.includes('injection_index'));
  assert.ok(keys.includes('power_l3'));
});

test('a device created again right after a restart starts afresh', async () => {
  const store = createMemoryStore();
  const devices = created(account(), { index: { value: 17312.307, at: NOW } });
  const s = await setup({ devices, store });
  await s.start();
  setIndex(s, 5);
  await s.wait(MINUTE);
  assert.ok(
    Object.values(store.data.indexes).some((e) => e.guard.held),
    'the drop is held',
  );
  await s.app.stop();
  const fresh = created();
  const again = await setup({
    devices: fresh.filter((d) => d.external_id !== D(ELEC)),
    store,
    cloud: s.cloud,
    now: NOW + MINUTE + 1000,
  });
  setIndex(again, 5);
  again.gladys.onDeviceCreated((d) => again.app.onDeviceCreated(d));
  await again.app.start(CONFIG);
  await again.gladys.fake.deviceCreated(fresh.find((d) => d.external_id === D(ELEC)));
  assert.ok(
    Object.values(store.data.indexes).every((e) => !e.guard.held),
    'the old guard is erased',
  );
  await again.wait(2 * MINUTE);
  assert.deepEqual(again.statesOf(INDEX), [5]);
  assert.doesNotMatch(statusOf(again).message.en, /held back/);
});

test('a device of another integration or a bad id is ignored', async () => {
  const s = await setup();
  await s.start();
  assert.equal(s.app.isMeterId(D(ELEC)), true);
  assert.equal(s.app.isMeterId('ext:other:meter:abc'), false);
  assert.equal(s.app.isMeterId(`${D('a')}/../x`), false);
  assert.equal(s.app.isMeterId(undefined), false);
});

test('/data unreadable: values go on, no index, never overwritten; read again every 10 s', async () => {
  const store = createMemoryStore({ salt: 'b'.repeat(64), lastAttemptAt: NOW - HOUR });
  store.broken = true;
  const s = await setup({ store, devices: created() });
  await s.start();
  assert.deepEqual(s.statesOf(F(ELEC, 'power')), [1234]);
  assert.deepEqual(s.statesOf(INDEX), []);
  assert.equal(store.saves, 0);
  assert.match(statusOf(s).message.en, /cannot be read/);
  const loads = store.loads;
  await s.advance(10_000);
  await s.app.loading;
  assert.equal(store.loads, loads + 1);
  store.broken = false;
  await s.advance(10_000);
  await s.app.loading;
  assert.doesNotMatch(statusOf(s).message.en, /cannot be read/);
  assert.equal(store.data.salt, 'b'.repeat(64));
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  await s.advance(60_000);
  assert.equal(store.loads, loads + 2, 'no more reads once readable');
});

test('/data slow: the start waits 2 s at most, one read of /data at a time', async () => {
  const store = createMemoryStore();
  store.slow = true;
  const s = await setup({ store, devices: created() });
  const started = s.app.start(CONFIG);
  // The wait for /data is armed on a timer: let it be set, then run it out.
  for (let i = 0; i < 100 && s.pending.size === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await s.advance(2000);
  await started;
  await s.wait(0);
  assert.equal(reads(s), 1);
  assert.deepEqual(s.statesOf(INDEX), []);
  await s.advance(60_000);
  assert.equal(store.loads, 1, 'never a second read while one runs');
  store.slow = false;
  store.release();
  await s.app.loading;
  await s.wait(MINUTE);
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
});

test('a save of /data that fails is logged, the reads go on', async () => {
  const store = createMemoryStore();
  store.failSave = true;
  const s = await setup({ store, devices: created() });
  await s.start();
  assert.deepEqual(s.statesOf(INDEX), [17312.307]);
  assert.ok(s.lines.some((l) => /Saving the smart-me state in \/data failed \(ENOSPC\)/.test(l)));
});

test('connected: getConfig failing is retried, spaced, with a status; then the start', async () => {
  const s = await setup({ devices: created() });
  let fails = 2;
  const getConfig = async () => {
    if (fails > 0) {
      fails -= 1;
      throw new Error('gladys busy');
    }
    return CONFIG;
  };
  await s.app.connected(getConfig);
  assert.equal(statusOf(s).connected, false);
  assert.match(
    statusOf(s).message.en,
    /could not give the configuration of the integration: new try in 10 s/,
  );
  await s.advance(10_000);
  assert.match(statusOf(s).message.en, /new try in 20 s/);
  assert.equal(reads(s), 0);
  await s.advance(20_000);
  await s.app.idle();
  assert.equal(reads(s), 1);
  assert.equal(statusOf(s).connected, true);
});

test('a stop cancels every timer: nothing runs after it', async () => {
  const store = createMemoryStore();
  store.broken = true;
  const s = await setup({ store });
  await s.start();
  await s.app.stop();
  assert.equal(s.pending.size, 0);
  const calls = s.cloud.calls.length;
  await s.wait(2 * HOUR);
  assert.equal(s.cloud.calls.length, calls);
});

test('incomplete form: a status, no request', async () => {
  const cloud = createCloud();
  const s = await setup({ cloud, config: { username: USERNAME } });
  await s.start();
  assert.equal(statusOf(s).connected, false);
  assert.match(statusOf(s).message.en, /Enter the user name/);
  assert.equal(cloud.calls.length, 0);
});

test('every request goes to api.smart-me.com in HTTPS, GET only, our own User-Agent', async () => {
  const cloud = createCloud();
  const s = await setup({ cloud, devices: created() });
  await s.start();
  for (const call of cloud.calls) {
    assert.equal(call.host, 'api.smart-me.com');
    assert.equal(call.protocol, 'https:');
    assert.equal(call.method, 'GET');
    assert.equal(call.init.redirect, 'manual');
    assert.match(
      call.init.headers['user-agent'],
      /^gladys-smart-me\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-smart-me\)$/,
    );
  }
});

test('a read asked while refused (a timer left over) sends nothing', async () => {
  const cloud = createCloud();
  cloud.data.password = 'other';
  const s = await setup({ cloud });
  await s.start();
  assert.equal(cloud.calls.length, 1);
  await s.advance(2 * HOUR);
  await s.app.tick();
  assert.equal(cloud.calls.length, 1);
});

test('/data read late, after other credentials were saved: its refusal is dropped', async () => {
  const salt = 'e'.repeat(64);
  const store = createMemoryStore({
    salt,
    refused: { tags: refusedTags(salt, CONFIG), at: NOW - HOUR, status: 401 },
  });
  store.slow = true;
  const cloud = createCloud();
  const s = await setup({ store, cloud });
  const started = s.app.start(CONFIG);
  for (let i = 0; i < 100 && s.pending.size === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await s.advance(2000);
  await started;
  const other = s.app.start({ username: 'other@example.test', password: 'x' });
  for (let i = 0; i < 100 && !s.app.session.client?.authorization?.includes('b3RoZX'); i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  store.slow = false;
  store.release();
  await other;
  assert.equal(store.data.refused, null, 'the refusal of the former credentials is not kept');
});
