// -----------------------------------------------------------------------------
// The Gladys devices of a smart-me account (one per electricity meter) and
// their states. Pure.
//
// External ids (forever): `ext:<selector>:meter:<uuid>` (src/constants.js);
// feature keys (forever): FEATURE below.
//
// Energy rules of the Gladys core (server/utils/constants.js and the
// energy-monitoring service), as in gladys-inexogy and gladys-p1-monitor:
// - `consumption_index` is the ONLY energy-sensor / index feature: the
//   meter's own import register (else its total register), checked by the
//   guard (src/guard.js), never 0; the core derives the consumption and its
//   cost from its deltas, by itself. Never a sum of the tariffs, never the
//   export, never a daily total;
// - the tariff registers (T1, T2) and the export register are plain
//   sensors, kWh in the name: as indexes they would be counted a second
//   time, or billed;
// - `power` is the only energy-sensor / power feature, signed as smart-me
//   gives it; the power of each phase is a plain sensor;
// - units: only the ones the core lists for the category
//   (DEVICE_FEATURE_UNITS_BY_CATEGORY): W, V, kWh for energy-sensor, none
//   for unknown (the unit is then in the name).
// Read-only: no feature is ever writable, no switch (the relays of some
// smart-me meters are never commanded).
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { COUNTER_MAX, DEVICE_TYPE, POWER_MAX, VOLTAGE_MAX } from './constants.js';
import { NO_CAPABILITIES } from './smartme/model.js';

/** Feature keys (forever). */
export const FEATURE = {
  POWER: 'power',
  CONSUMPTION_INDEX: 'consumption_index',
  CONSUMPTION_T1: 'consumption_t1',
  CONSUMPTION_T2: 'consumption_t2',
  INJECTION_INDEX: 'injection_index',
  phasePower: (n) => `power_l${n}`,
  phaseVoltage: (n) => `voltage_l${n}`,
};

/** The external ids of a meter. */
export const ids = (gladys, meterId) => gladys.externalIds(DEVICE_TYPE, meterId);

const feature = (external, key, name, category, type, extra = {}) => ({
  name,
  external_id: external.feature(key),
  category,
  type,
  min: 0,
  max: COUNTER_MAX,
  read_only: true,
  has_feedback: false,
  keep_history: true,
  ...extra,
});

/** A value shown, never summed nor billed: no energy category, no unit (it is in the name). */
const plain = (external, key, name, extra = {}) =>
  feature(external, key, name, C.UNKNOWN, T.SENSOR.DECIMAL, extra);

/**
 * The device name (30 characters at most): the name the user gave it at
 * smart-me, else "smart-me <last 4 digits of the serial>". Never the whole
 * serial number.
 */
export function deviceNameOf(meter) {
  if (meter.name) return meter.name;
  return meter.serialTail ? `smart-me meter ${meter.serialTail}` : 'smart-me meter';
}

/**
 * The device of a meter, with the features its capabilities show
 * (src/smartme/model.js capabilitiesOf). The features are fixed when the
 * user creates it. Undefined when the meter shows nothing we can publish.
 */
export function buildMeter(gladys, meter, capabilities) {
  const external = ids(gladys, meter.id);
  const caps = { ...NO_CAPABILITIES, ...capabilities };
  const features = [];
  if (caps.power) {
    features.push(
      feature(external, FEATURE.POWER, 'Power', C.ENERGY_SENSOR, T.ENERGY_SENSOR.POWER, {
        unit: U.WATT,
        min: -POWER_MAX,
        max: POWER_MAX,
      }),
    );
  }
  if (caps.consumption) {
    features.push(
      feature(
        external,
        FEATURE.CONSUMPTION_INDEX,
        'Consumption index',
        C.ENERGY_SENSOR,
        T.ENERGY_SENSOR.INDEX,
        { unit: U.KILOWATT_HOUR },
      ),
    );
  }
  if (caps.tariffs) {
    features.push(
      plain(external, FEATURE.CONSUMPTION_T1, 'Index tariff 1 (kWh)'),
      plain(external, FEATURE.CONSUMPTION_T2, 'Index tariff 2 (kWh)'),
    );
  }
  if (caps.injection) {
    features.push(plain(external, FEATURE.INJECTION_INDEX, 'Export index (kWh)'));
  }
  for (let n = 1; n <= Math.min(3, caps.phases); n += 1) {
    // Live values: no history unless the user turns it on.
    features.push(
      plain(external, FEATURE.phasePower(n), `Power L${n} (W)`, {
        min: -POWER_MAX,
        max: POWER_MAX,
        keep_history: false,
      }),
    );
  }
  for (let n = 1; n <= Math.min(3, caps.voltage); n += 1) {
    features.push(
      feature(
        external,
        FEATURE.phaseVoltage(n),
        `Voltage L${n}`,
        C.ENERGY_SENSOR,
        T.ENERGY_SENSOR.VOLTAGE,
        { unit: U.VOLT, max: VOLTAGE_MAX, keep_history: false },
      ),
    );
  }
  if (features.length === 0) {
    return undefined;
  }
  return {
    name: deviceNameOf(meter),
    external_id: external.device,
    features,
    params: [],
  };
}

/**
 * The capabilities a CREATED device carries (its features): the device
 * published again never has fewer features than the one the user created.
 */
export function capabilitiesOfDevice(device) {
  const keys = new Set(
    (device?.features ?? []).map((f) =>
      String(f?.external_id ?? '')
        .split(':')
        .at(-1),
    ),
  );
  if (keys.size === 0) {
    return undefined;
  }
  const last = (key) => [1, 2, 3].reduce((n, i) => (keys.has(key(i)) ? i : n), 0);
  return {
    ...NO_CAPABILITIES,
    power: keys.has(FEATURE.POWER),
    phases: last(FEATURE.phasePower),
    voltage: last(FEATURE.phaseVoltage),
    consumption: keys.has(FEATURE.CONSUMPTION_INDEX),
    tariffs: keys.has(FEATURE.CONSUMPTION_T1) || keys.has(FEATURE.CONSUMPTION_T2),
    injection: keys.has(FEATURE.INJECTION_INDEX),
  };
}

/** What a feature declaration holds (a created feature also carries Gladys' own fields). */
const DECLARED = [
  'id',
  'name',
  'external_id',
  'category',
  'type',
  'unit',
  'min',
  'max',
  'read_only',
  'has_feedback',
  'keep_history',
  'energy_parent_id',
];

/**
 * A device republished in Discovery never loses a feature of the device the
 * user created (the core would mark it `structure_changed`, and "Update"
 * would delete that feature and its history): the features of the created
 * device that the new build lacks are kept as they are (gladys-inexogy).
 */
export function keepCreatedFeatures(built, created) {
  if (!created) {
    return built;
  }
  const have = new Set(built.features.map((f) => f.external_id));
  const kept = (created.features ?? [])
    .filter((f) => f?.external_id && !have.has(f.external_id))
    .map((f) =>
      Object.fromEntries(
        DECLARED.filter((k) => f[k] !== undefined && f[k] !== null).map((k) => [k, f[k]]),
      ),
    );
  return kept.length === 0 ? built : { ...built, features: [...built.features, ...kept] };
}

export const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

const state = (external, key, value, digits) =>
  isNumber(value)
    ? [{ device_feature_external_id: external.feature(key), state: round(value, digits) }]
    : [];

/** A value within [min, max], else undefined (a glitch, not sent). */
export const within = (value, max, min = 0) =>
  isNumber(value) && value >= min && value <= max ? value : undefined;

/** A counter: never 0 (nor below), never absurd. */
const counter = (external, key, value) =>
  isNumber(value) && value > 0 && value <= COUNTER_MAX ? state(external, key, value, 3) : [];

/** The live values of an electricity meter: power, phases, voltages (0 V is no voltage). */
export function liveStates(external, v) {
  return [
    ...state(external, FEATURE.POWER, within(v.power, POWER_MAX, -POWER_MAX), 0),
    ...v.phasePower.flatMap((p, i) =>
      state(external, FEATURE.phasePower(i + 1), within(p, POWER_MAX, -POWER_MAX), 0),
    ),
    ...v.voltage.flatMap((u, i) =>
      isNumber(u) && u > 0
        ? state(external, FEATURE.phaseVoltage(i + 1), within(u, VOLTAGE_MAX), 1)
        : [],
    ),
  ];
}

/**
 * The counters of an electricity meter. `consumptionIndex`: the value the
 * IndexGuard let through (undefined: not sent this time).
 */
export function counterStates(external, v, consumptionIndex) {
  return [
    ...counter(external, FEATURE.CONSUMPTION_INDEX, consumptionIndex),
    ...counter(external, FEATURE.CONSUMPTION_T1, v.t1),
    ...counter(external, FEATURE.CONSUMPTION_T2, v.t2),
    ...counter(external, FEATURE.INJECTION_INDEX, v.export),
  ];
}
