// -----------------------------------------------------------------------------
// The answer of GET /Devices, read into plain values. Pure.
//
// After the `Device` schema of the official OpenAPI description:
// - `id` (UUID), `name` (set by the user), `serial`, `isEnabled` ("disabled
//   devices don't receive new values"), `deviceEnergyType` (1: electricity);
// - `activePower`, `activePowerL1..L3` in `activePowerUnit` (kW or W);
// - `counterReading` (total energy used), `counterReadingImport`,
//   `counterReadingExport`, `counterReadingT1`, `counterReadingT2` in
//   `counterReadingUnit` (kWh or Wh);
// - `voltageL1..L3` in V; `valueDate`: the last time the device reached the
//   smart-me cloud.
// A value whose unit is missing or unknown is never read (unknown stays
// unknown). A missing value, `null` or a text is never read as 0. Only own
// keys are read, the array is walked once and bounded, the texts bounded.
// The serial number is never kept whole (a meter identifier): its last four
// digits only, for a name when the user gave none.
// -----------------------------------------------------------------------------

import { ENERGY_TYPE, ID_PATTERN, MAX_DEVICES, MAX_METERS, MAX_NAME } from '../constants.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/** A usable device id (a UUID, kept in lower case), else undefined. */
export function idOf(value) {
  if (typeof value !== 'string' || value.length !== 36) {
    return undefined;
  }
  const id = value.toLowerCase();
  return ID_PATTERN.test(id) ? id : undefined;
}

/**
 * A name to show: the user's own, without control characters, at most
 * MAX_NAME characters (cut on a character, never inside a surrogate pair);
 * undefined when nothing printable is left.
 */
export function nameOf(value) {
  if (typeof value !== 'string' || value.length > 1000) {
    return undefined;
  }
  // A control character (a line break...) becomes a space, never glued text.
  const clean = [...value.normalize('NFC')]
    .map((char) => {
      const code = char.codePointAt(0);
      return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
        ? ' '
        : char;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean === '') {
    return undefined;
  }
  return [...clean].slice(0, MAX_NAME).join('').trim();
}

/** The last four digits of the serial number, else undefined. */
export function serialTailOf(value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    return undefined;
  }
  return String(value).slice(-4);
}

/** W per unit of `activePowerUnit`, undefined for a unit we do not know. */
export function powerScaleOf(unit) {
  const text = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  return text === 'kw' ? 1000 : text === 'w' ? 1 : undefined;
}

/** kWh per unit of `counterReadingUnit`, undefined for a unit we do not know. */
export function energyScaleOf(unit) {
  const text = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  return text === 'kwh' ? 1 : text === 'wh' ? 0.001 : undefined;
}

const scaled = (raw, key, scale) => {
  const value = own(raw, key);
  return scale !== undefined && finite(value) ? value * scale : undefined;
};

/** A date of the cloud (ISO 8601 with its zone) -> ms, undefined otherwise. */
export function dateOf(value) {
  if (typeof value !== 'string' || value.length > 40) {
    return undefined;
  }
  // Without a zone the date would be read in the zone of Gladys: refused.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return undefined;
  }
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/**
 * The values of an electricity meter, in W, V and kWh:
 * `{ power, phasePower: [3], voltage: [3], total, import, export, t1, t2 }`.
 */
export function valuesOf(raw) {
  const p = powerScaleOf(own(raw, 'activePowerUnit'));
  const e = energyScaleOf(own(raw, 'counterReadingUnit'));
  return {
    power: scaled(raw, 'activePower', p),
    phasePower: [1, 2, 3].map((n) => scaled(raw, `activePowerL${n}`, p)),
    voltage: [1, 2, 3].map((n) => scaled(raw, `voltageL${n}`, 1)),
    total: scaled(raw, 'counterReading', e),
    import: scaled(raw, 'counterReadingImport', e),
    export: scaled(raw, 'counterReadingExport', e),
    t1: scaled(raw, 'counterReadingT1', e),
    t2: scaled(raw, 'counterReadingT2', e),
  };
}

/** The text of `valueDate` (bounded, printable ASCII), for the dedup of a date we cannot read. */
export function dateTextOf(value) {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 40 &&
    /^[\x20-\x7e]+$/.test(value)
    ? value
    : undefined;
}

/**
 * One electricity meter of /Devices:
 * `{ id, name, serialTail, enabled, valueDate, valueDateText, values }`.
 * `valueDate`: ms, or undefined when null, absent or without a zone (an age
 * we cannot know); `valueDateText`: its text when it is one, bounded.
 */
export function parseMeter(raw, id) {
  return {
    id,
    name: nameOf(own(raw, 'name')),
    serialTail: serialTailOf(own(raw, 'serial')),
    // Only an explicit `false` is a disabled device.
    enabled: own(raw, 'isEnabled') !== false,
    valueDate: dateOf(own(raw, 'valueDate')),
    valueDateText: dateTextOf(own(raw, 'valueDate')),
    values: valuesOf(raw),
  };
}

/**
 * The answer of /Devices: `{ meters, skipped, unsupported, truncated }`, or
 * undefined when it is not a list. At most MAX_METERS electricity meters;
 * one id once; at most MAX_DEVICES entries walked.
 */
export function parseDevices(json) {
  if (!Array.isArray(json)) {
    return undefined;
  }
  const meters = [];
  const seen = new Set();
  let skipped = 0;
  let unsupported = 0;
  let truncated = json.length > MAX_DEVICES;
  for (const raw of json.slice(0, MAX_DEVICES)) {
    if (!isObject(raw)) {
      skipped += 1;
      continue;
    }
    const id = idOf(own(raw, 'id'));
    if (!id) {
      skipped += 1;
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (own(raw, 'deviceEnergyType') !== ENERGY_TYPE.ELECTRICITY) {
      unsupported += 1;
      continue;
    }
    if (meters.length >= MAX_METERS) {
      truncated = true;
      continue;
    }
    meters.push(parseMeter(raw, id));
  }
  return { meters, skipped, unsupported, truncated };
}

/** What a meter shows it gives: nothing until its values say so. */
export const NO_CAPABILITIES = Object.freeze({
  power: false,
  phases: 0,
  voltage: 0,
  consumption: false,
  importRegister: false,
  tariffs: false,
  injection: false,
});

const positive = (value) => finite(value) && value > 0;

/**
 * The capabilities the values of a meter show. A counter counts only once
 * above 0 (a meter without injection may answer 0). The consumption index
 * is the import register when the meter has one, else `counterReading`.
 */
export function capabilitiesOf(values) {
  if (!values) {
    return { ...NO_CAPABILITIES };
  }
  const last = (list) => list.reduce((n, value, i) => (finite(value) ? i + 1 : n), 0);
  return {
    power: finite(values.power),
    phases: last(values.phasePower),
    voltage: last(values.voltage),
    consumption: positive(values.import) || positive(values.total),
    importRegister: positive(values.import),
    tariffs: positive(values.t1) || positive(values.t2),
    injection: positive(values.export),
  };
}

/** Both capabilities together: what one shows stays (never fewer features). */
export function mergeCapabilities(a, b) {
  if (!a) return b ? { ...NO_CAPABILITIES, ...b } : undefined;
  if (!b) return { ...NO_CAPABILITIES, ...a };
  return {
    power: Boolean(a.power || b.power),
    phases: Math.max(a.phases ?? 0, b.phases ?? 0),
    voltage: Math.max(a.voltage ?? 0, b.voltage ?? 0),
    consumption: Boolean(a.consumption || b.consumption),
    importRegister: Boolean(a.importRegister || b.importRegister),
    tariffs: Boolean(a.tariffs || b.tariffs),
    injection: Boolean(a.injection || b.injection),
  };
}

/**
 * The register a consumption index reads, decided ONCE per index feature
 * and kept in /data with its guard (src/app.js): `import` when the meter
 * showed an import register (in this read or an earlier one of this
 * process), else `total` (`counterReading`); undefined while neither is
 * above 0.
 */
export const indexSourceOf = (values, caps) =>
  caps?.importRegister || positive(values?.import)
    ? 'import'
    : positive(values?.total)
      ? 'total'
      : undefined;

/** The register of `source`: never the other one (no fallback, no mix). */
export const indexRegisterOf = (values, source) =>
  source === 'import' ? values?.import : source === 'total' ? values?.total : undefined;
