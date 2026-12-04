// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  ACTIONS,
  POLL_DEFAULT_MIN,
  POLL_MAX_MIN,
  POLL_MIN_MIN,
  USER_AGENT,
} from '../src/constants.js';
import { normalizeConfig } from '../src/config.js';
import { buildMeter } from '../src/devices.js';
import { capabilitiesOf, parseDevices } from '../src/smartme/model.js';
import { threePhase } from './helpers/fakeCloud.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const dockerfile = read('Dockerfile');
const SEMVER = /^\d+\.\d+\.\d+$/;

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) {
      yield* texts(item, `${path}[${i}]`);
    }
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      yield* texts(value, `${path}.${key}`);
    }
  }
}

test('the store basics; one version everywhere (the Release workflow owns it)', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  // Never a fixed version here: the release bumps all of them together.
  assert.match(manifest.version, SEMVER);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-smart-me:${manifest.version}`);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.packages[''].name, pkg.name);
  assert.equal(pkg.name, 'gladys-smart-me');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.deepEqual(manifest.categories, ['energy']);
  assert.deepEqual(manifest.countries, ['CH']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.gladys_version, '>=5.3.0');
  assert.equal(manifest.keywords, undefined);
  assert.match(
    manifest.cover_image,
    /^https:\/\/raw\.githubusercontent\.com\/LM1LC3N7\/gladys-smart-me\//,
  );
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(manifest.description.en, /Unofficial/);
  assert.match(manifest.description.fr, /Non officiel/);
});

test('the User-Agent carries the version of package.json, never a version written by hand', () => {
  assert.equal(
    USER_AGENT,
    `gladys-smart-me/${pkg.version} (+https://github.com/LM1LC3N7/gladys-smart-me)`,
  );
  for (const file of ['src/constants.js', 'src/smartme/client.js', 'src/app.js']) {
    assert.doesNotMatch(read(file), /['"`]\d+\.\d+\.\d+['"`]/, file);
  }
});

test('the cover is an 800 x 534 PNG', () => {
  const png = readFileSync(new URL('../cover.png', import.meta.url));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 534);
});

test('the docs say it was never tested with a real device', () => {
  assert.match(read('docs/fr.md'), /[Jj]amais\s+testé\s+avec\s+un\s+vrai\s+appareil/);
  assert.match(read('docs/en.md'), /[Nn]ever\s+tested\s+with\s+a\s+real\s+device/);
  assert.match(read('README.md'), /[Nn]ever\s+tested\s+with\s+a\s+real\s+device/);
});

test('every text is in English and French; placeholders too', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) {
      assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
    }
  }
  for (const field of manifest.config_schema) {
    if ('placeholder' in field) {
      assert.equal(typeof field.placeholder, 'object', `${field.key}.placeholder`);
    }
  }
});

test('the configuration matches the code; no key starts with gladys_; no secret default', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  assert.deepEqual(Object.keys(fields), ['intro', 'username', 'password', 'poll_minutes']);
  for (const key of Object.keys(fields)) {
    assert.ok(!key.startsWith('gladys_'), key);
  }
  assert.equal(fields.password.type, 'secret');
  assert.ok(!('default' in fields.password));
  assert.ok(!('default' in fields.username));
  assert.match(fields.password.description.fr, /Gardé par Gladys dans sa base, jamais réaffiché/);
  assert.match(fields.password.description.en, /Kept by Gladys in its database, never shown again/);
  assert.equal(fields.poll_minutes.default, POLL_DEFAULT_MIN);
  assert.equal(fields.poll_minutes.min, POLL_MIN_MIN);
  assert.equal(fields.poll_minutes.max, POLL_MAX_MIN);
  assert.equal(normalizeConfig({}).pollMinutes, fields.poll_minutes.default);
  assert.equal(normalizeConfig({ poll_minutes: 0 }).pollMinutes, POLL_MIN_MIN);
  assert.equal(normalizeConfig({ poll_minutes: '999' }).pollMinutes, POLL_MAX_MIN);
  assert.equal(normalizeConfig({ poll_minutes: '1.5' }).pollMinutes, POLL_DEFAULT_MIN);
  for (const link of fields.intro.links) {
    assert.match(link.url, /^https:\/\//);
  }
});

test('the user name and the password, normalized for HTTP Basic', () => {
  assert.equal(normalizeConfig({ username: ' a@b.ch ' }).username, 'a@b.ch');
  assert.equal(normalizeConfig({ username: 'a:b@c.ch' }).username, '');
  assert.equal(normalizeConfig({ username: 'a\r\nb' }).username, '');
  assert.equal(normalizeConfig({ password: ' with spaces ' }).password, ' with spaces ');
  assert.equal(normalizeConfig({ password: 'line\nbreak' }).password, '');
  assert.equal(normalizeConfig({ password: 'x'.repeat(257) }).password, '');
});

test('the actions of the manifest are the handlers of the code; read-only', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(index.includes('onAction(ACTIONS.TEST'));
  assert.ok(index.includes('onAction(ACTIONS.ACCEPT_HELD'));
  assert.ok(index.includes('onDeviceCreated'));
  assert.ok(index.includes("on('connected'"));
  assert.ok(!index.includes('onSetValue'), 'no command: read-only');
  const client = read('src/smartme/client.js').replace(/\/\/.*$/gm, '');
  assert.ok(!/method: '(POST|PUT|PATCH|DELETE)'/.test(client), 'GET only');
});

test('no supported_options anywhere; were there any, labels would be non-empty strings', () => {
  const [meter] = parseDevices([threePhase()]).meters;
  const device = buildMeter(
    createFakeGladys({ selector: 'smart-me' }),
    meter,
    capabilitiesOf(meter.values),
  );
  for (const feature of device.features) {
    for (const option of feature.supported_options ?? []) {
      assert.equal(typeof option.label, 'string');
      assert.equal(option.label, option.label.trim());
      assert.ok(option.label.length > 0);
    }
    assert.equal(feature.supported_options, undefined);
  }
});

test('the licenses ship in the image; no name in LICENSE', () => {
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
  assert.match(read('THIRD_PARTY_NOTICES.md'), /OpenAPI/);
});

test('the code never feeds the energy consumption endpoint nor scene events', () => {
  for (const file of ['index.js', 'src/app.js', 'src/devices.js']) {
    assert.doesNotMatch(read(file), /publishEnergyConsumption\(/, file);
    assert.doesNotMatch(read(file), /publishSceneEvent\(/, file);
  }
});
