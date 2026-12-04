// -----------------------------------------------------------------------------
// A fake smart-me API, after the `Device` schema of the official OpenAPI
// description: `fetch` answers GET /Devices from a scripted account (HTTP
// Basic checked), records every call (never kept outside the test), and can
// hold the answers back (a slow cloud) until the test releases them. Every
// answer carries a Date header from `cloud.now`.
// -----------------------------------------------------------------------------

export const USERNAME = 'meter@example.test';
export const PASSWORD = 'pa:ss w0rd!';
export const ELEC = '6f0d2a1c-3b4e-4f5a-8b9c-0d1e2f3a4b5c';
export const SINGLE = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
export const WATER = '1b2c3d4e-5f60-4718-893a-4b5c6d7e8f90';
export const SERIAL = 123456789;

const json = (status, body, headers = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** The error of AbortSignal.timeout. */
export const timeoutError = () => new DOMException('The operation timed out.', 'TimeoutError');

/** A three-phase meter with import and export registers (values in kW and kWh). */
export function threePhase() {
  return {
    id: ELEC,
    name: 'Wohnung',
    serial: SERIAL,
    isEnabled: true,
    deviceEnergyType: 1,
    meterSubType: 4,
    familyType: 7,
    activePower: 1.234,
    activePowerL1: 0.5,
    activePowerL2: 0.4,
    activePowerL3: 0.334,
    activePowerUnit: 'kW',
    counterReading: 17312.307,
    counterReadingUnit: 'kWh',
    counterReadingT1: 10000.1,
    counterReadingT2: 7312.207,
    counterReadingImport: 17312.307,
    counterReadingExport: 1.15,
    switchOn: true,
    voltage: 230.5,
    voltageL1: 230.1,
    voltageL2: 229.8,
    voltageL3: 231,
    current: 5.2,
    valueDate: null,
  };
}

/** A default account: a three-phase meter, a single-phase plug meter without name, a water meter. */
export function account() {
  return {
    username: USERNAME,
    password: PASSWORD,
    devices: [
      threePhase(),
      {
        id: SINGLE.toUpperCase(),
        name: null,
        serial: 987654321,
        isEnabled: true,
        deviceEnergyType: 1,
        familyType: 1,
        activePower: 45,
        activePowerUnit: 'W',
        counterReading: 12345,
        counterReadingUnit: 'Wh',
        voltage: 230,
        valueDate: null,
      },
      {
        id: WATER,
        name: 'Wasser',
        serial: 555,
        isEnabled: true,
        deviceEnergyType: 2,
        counterReading: 123.4,
        counterReadingUnit: 'm3',
        valueDate: null,
      },
    ],
  };
}

/**
 * `valueDate: raw(x)` sends `x` as it is (null, a text without a zone,
 * undefined: the key left out), instead of "now" for null.
 */
export const raw = (value) => ({ raw: value });
const isRaw = (value) => value !== null && typeof value === 'object' && 'raw' in value;

/**
 * `cloud.override(path, init)` may return a Response, 'timeout' or undefined
 * (the account answers). A device with `valueDate: null` is dated
 * `cloud.now()` at each answer (a meter that reports all the time).
 */
export function createCloud(data = account()) {
  const cloud = {
    data,
    calls: [],
    now: () => Date.now(),
    override: () => undefined,
    hold: false,
    held: [],
    release() {
      const held = cloud.held;
      cloud.held = [];
      for (const resolve of held) resolve();
    },
    count: (re) => cloud.calls.filter((c) => re.test(c.path)).length,
    async fetch(url, init = {}) {
      const parsed = new URL(url);
      const path = `${parsed.pathname}${parsed.search}`;
      const call = {
        host: parsed.host,
        protocol: parsed.protocol,
        method: init.method ?? 'GET',
        path,
        init,
      };
      cloud.calls.push(call);
      if (cloud.hold) {
        await new Promise((resolve) => cloud.held.push(resolve));
      }
      const special = cloud.override(path, init);
      if (special === 'timeout') throw timeoutError();
      if (special) return special;
      return cloud.answer(parsed, init);
    },
    answer(parsed, init) {
      const d = cloud.data;
      const date = { date: new Date(cloud.now()).toUTCString() };
      const expected = `Basic ${Buffer.from(`${d.username}:${d.password}`).toString('base64')}`;
      if (init.headers?.authorization !== expected) {
        return json(401, '', date);
      }
      if (parsed.pathname === '/Devices') {
        const at = new Date(cloud.now()).toISOString();
        return json(
          200,
          d.devices.map((device) => ({
            ...device,
            valueDate: isRaw(device.valueDate) ? device.valueDate.raw : (device.valueDate ?? at),
          })),
          date,
        );
      }
      return json(404, '', date);
    },
  };
  return cloud;
}

export const response = json;
