// -----------------------------------------------------------------------------
// The answer of /Devices read into plain values, and the devices built from
// them (pure).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  capabilitiesOf,
  dateOf,
  idOf,
  indexRegisterOf,
  indexSourceOf,
  mergeCapabilities,
  nameOf,
  parseDevices,
  valuesOf,
} from '../src/smartme/model.js';
import {
  FEATURE,
  buildMeter,
  capabilitiesOfDevice,
  counterStates,
  ids,
  liveStates,
} from '../src/devices.js';
import { MAX_DEVICES, MAX_METERS } from '../src/constants.js';
import { ELEC, account, threePhase } from './helpers/fakeCloud.js';

const gladys = createFakeGladys({ selector: 'smart-me' });

test('the device list: electricity meters only, one id once, ids in lower case', () => {
  const data = account().devices;
  data.push({ ...threePhase() }, null, { id: 'not-a-uuid', deviceEnergyType: 1 }, 'x');
  const list = parseDevices(data);
  assert.deepEqual(
    list.meters.map((m) => m.id),
    [ELEC, '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d'],
  );
  assert.equal(list.unsupported, 1);
  assert.equal(list.skipped, 3);
  assert.equal(list.truncated, false);
  assert.equal(parseDevices({}), undefined);
  assert.equal(parseDevices(null), undefined);
});

test('bounded: MAX_METERS meters, MAX_DEVICES entries walked', () => {
  const many = Array.from({ length: MAX_METERS + 3 }, (_, i) => ({
    ...threePhase(),
    id: `6f0d2a1c-3b4e-4f5a-8b9c-${String(i).padStart(12, '0')}`,
  }));
  const list = parseDevices(many);
  assert.equal(list.meters.length, MAX_METERS);
  assert.equal(list.truncated, true);
  const huge = parseDevices(Array.from({ length: MAX_DEVICES + 1 }, () => null));
  assert.equal(huge.truncated, true);
  assert.equal(huge.skipped, MAX_DEVICES);
});

test('ids: a UUID only (no dot, colon or slash), in lower case', () => {
  assert.equal(idOf(ELEC.toUpperCase()), ELEC);
  for (const bad of ['', 'x', `${ELEC}:x`, '../../../../../../../../../../../../x', 12, null]) {
    assert.equal(idOf(bad), undefined, String(bad));
  }
});

test('names: 30 characters at most, no control character, never empty', () => {
  assert.equal(nameOf('  Wohnung\n2  '), 'Wohnung 2');
  assert.equal(nameOf('x'.repeat(40)).length, 30);
  assert.equal([...nameOf('é'.repeat(29) + '😀😀')].length, 30);
  assert.equal(nameOf('\u0000\u0007'), undefined);
  assert.equal(nameOf(42), undefined);
});

test('units: kW and W, kWh and Wh; any other unit is unknown, never a guess', () => {
  const v = valuesOf({
    activePower: 1.5,
    activePowerUnit: 'kW',
    counterReading: 2500,
    counterReadingUnit: 'Wh',
  });
  assert.equal(v.power, 1500);
  assert.equal(v.total, 2.5);
  const w = valuesOf({
    activePower: 1.5,
    activePowerUnit: 'MW',
    counterReading: 1,
    counterReadingUnit: 'm3',
  });
  assert.equal(w.power, undefined);
  assert.equal(w.total, undefined);
  const none = valuesOf({ activePower: 1.5, counterReading: 1 });
  assert.equal(none.power, undefined);
  assert.equal(none.total, undefined);
});

test('strict numbers: null, a text, NaN are unknown, never 0', () => {
  const v = valuesOf({
    activePower: '12',
    activePowerL1: null,
    activePowerUnit: 'W',
    counterReading: '',
    counterReadingUnit: 'kWh',
    voltageL1: Number.NaN,
  });
  assert.equal(v.power, undefined);
  assert.equal(v.phasePower[0], undefined);
  assert.equal(v.total, undefined);
  assert.equal(v.voltage[0], undefined);
});

test('the value date: ISO 8601 with a zone only', () => {
  assert.equal(dateOf('2026-12-04T10:05:00Z'), Date.parse('2026-12-04T10:05:00Z'));
  assert.equal(dateOf('2026-12-04T10:05:00.1234567+01:00'), Date.parse('2026-12-04T09:05:00.123Z'));
  assert.equal(dateOf('2026-12-04T10:05:00'), undefined);
  assert.equal(dateOf('yesterday'), undefined);
});

test('capabilities: what the values show, merged, never fewer', () => {
  const caps = capabilitiesOf(valuesOf(threePhase()));
  assert.deepEqual(caps, {
    power: true,
    phases: 3,
    voltage: 3,
    consumption: true,
    importRegister: true,
    tariffs: true,
    injection: true,
  });
  const less = capabilitiesOf(valuesOf({ ...threePhase(), counterReadingExport: 0 }));
  assert.equal(less.injection, false);
  assert.equal(mergeCapabilities(caps, less).injection, true);
  assert.equal(indexRegisterOf({ import: 2, total: 1 }, 'import'), 2);
  assert.equal(indexRegisterOf({ total: 1 }, 'import'), undefined, 'never the other register');
  assert.equal(indexRegisterOf({ import: 2, total: 1 }, 'total'), 1);
  assert.equal(indexRegisterOf({ import: 2, total: 1 }, undefined), undefined);
  assert.equal(indexSourceOf({ import: 2, total: 1 }), 'import');
  assert.equal(indexSourceOf({ total: 1 }, { importRegister: true }), 'import');
  assert.equal(indexSourceOf({ import: 0, total: 1 }), 'total');
  assert.equal(indexSourceOf({ import: null, total: 0 }), undefined);
});

test('the device: features by capability; the created device keeps its features', () => {
  const [meter] = parseDevices([threePhase()]).meters;
  const device = buildMeter(gladys, meter, capabilitiesOf(meter.values));
  assert.equal(device.features.length, 11);
  const caps = capabilitiesOfDevice(device);
  assert.equal(caps.phases, 3);
  assert.equal(caps.consumption, true);
  assert.equal(buildMeter(gladys, meter, {}), undefined);
});

test('states: power signed and bounded, voltages above 0, counters never 0', () => {
  const external = ids(gladys, ELEC);
  const live = liveStates(external, {
    power: -1500.4,
    phasePower: [2e6, undefined, -3],
    voltage: [0, 230.06, 5000],
  });
  assert.deepEqual(
    live.map((s) => [s.device_feature_external_id.split(':').at(-1), s.state]),
    [
      [FEATURE.POWER, -1500],
      ['power_l3', -3],
      ['voltage_l2', 230.1],
    ],
  );
  const counters = counterStates(external, { t1: 0, t2: 5.5, export: -1 }, 0);
  assert.deepEqual(
    counters.map((s) => s.state),
    [5.5],
  );
});
