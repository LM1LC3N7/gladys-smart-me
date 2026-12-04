// -----------------------------------------------------------------------------
// /data: no file is an empty state; a file that cannot be read is NOT (the
// app then never overwrites it); saves go one after the other. Errors of the
// file system are injected (no chmod: the tests may run as root).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileStore, indexKey, refusedTags } from '../src/store.js';
import { createCloud } from './helpers/fakeCloud.js';
import { CONFIG, created, setup } from './helpers/app.js';

const dirOf = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'smart-me-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('no file yet: an empty state; saves one after the other, 0600', async (t) => {
  const file = join(await dirOf(t), 'state.json');
  const store = createFileStore(file);
  assert.deepEqual(await store.load(), { ok: true, data: {} });
  await Promise.all([store.save({ a: 1 }), store.save({ a: 2 })]);
  assert.deepEqual(await store.load(), { ok: true, data: { a: 2 } });
  const { mode } = await fsp.stat(file);
  assert.equal(mode & 0o777, 0o600);
});

test('a file that cannot be read is not an empty state', async (t) => {
  const dir = await dirOf(t);
  for (const [name, content] of [
    ['cut.json', '{"indexes":'],
    ['array.json', '[1,2]'],
    ['null.json', 'null'],
    ['big.json', `{"x":"${'a'.repeat(1100 * 1024)}"}`],
  ]) {
    const file = join(dir, name);
    await writeFile(file, content);
    const result = await createFileStore(file).load();
    assert.equal(result.ok, false, name);
  }
  assert.deepEqual(await createFileStore(dir).load(), { ok: false, code: 'EISDIR' });
  for (const code of ['EACCES', 'EIO']) {
    const fs = {
      ...fsp,
      readFile: async () => {
        throw Object.assign(new Error(`${code} /data/secret-path`), { code });
      },
    };
    assert.deepEqual(await createFileStore(join(dir, 'cut.json'), fs).load(), { ok: false, code });
  }
});

test('the app never overwrites a /data file it could not read', async (t) => {
  const file = join(await dirOf(t), 'state.json');
  const broken = '{"indexes":{"x":{"guard":{"held":';
  await writeFile(file, broken);
  const s = await setup({ store: createFileStore(file), devices: created(), cloud: createCloud() });
  await s.start(CONFIG);
  await s.wait(5 * 60_000);
  assert.equal(await readFile(file, 'utf8'), broken);
  assert.ok(
    !s.gladys.fake.states.some((x) => x.device_feature_external_id.endsWith(':consumption_index')),
  );
  assert.ok(s.gladys.fake.states.some((x) => x.device_feature_external_id.endsWith(':power')));
});

test('the tags: 8 bits each, two labels; the index keys salted', () => {
  const salt = 'c'.repeat(64);
  const tags = refusedTags(salt, { username: 'u', password: 'p' });
  assert.equal(tags.length, 2);
  assert.ok(tags.every((x) => Number.isInteger(x) && x >= 0 && x <= 255));
  // Two labels: the two tags differ for most credentials.
  let same = 0;
  for (let i = 0; i < 256; i += 1) {
    const [a, b] = refusedTags(salt, { username: 'u', password: `p${i}` });
    if (a === b) same += 1;
  }
  assert.ok(same < 16, `${same} equal tags`);
  assert.match(indexKey(salt, 'ext:smart-me:meter:x:consumption_index'), /^[0-9a-f]{32}$/);
  assert.notEqual(indexKey(salt, 'a'), indexKey('d'.repeat(64), 'a'));
});
