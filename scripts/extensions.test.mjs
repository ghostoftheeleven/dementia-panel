import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { bundled, selected, validate, verify } from './extension-package.mjs';
import { restore, swap } from './extensions.mjs';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';

const dep = '@velafall/plugin-extensions';
const read = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));

test('server and client compile the same immutable plugin revision', () => {
  const sources = ['server', 'client'].map(workspace => {
    const pkg = read(workspace + '/package.json');
    const lock = read(workspace + '/package-lock.json').packages;
    const source = lock['node_modules/' + dep];
    assert.match(source.resolved, /^https:\/\/codeload\.github\.com\/ghostoftheeleven\/velafall-plugins\/tar\.gz\/[0-9a-f]{40}$/);
    assert.match(source.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.equal(source.resolved, pkg.dependencies[dep]);
    assert.equal(source.resolved, lock[''].dependencies[dep]);
    return source;
  });
  assert.deepEqual(...sources);
});

test('rejects broken metadata, archive substitution and incompatible pins', () => {
  const base = { ...bundled(), version: '1.9.9' };
  const integrity = 'sha512-' + createHash('sha512').update('v2').digest('base64');
  const pin = { ...base, version: '1.10.0', commit: 'a'.repeat(40), integrity };
  assert.deepEqual(selected(pin, base), pin);
  assert.deepEqual(selected(base, pin), pin);
  assert.deepEqual(selected({ ...pin, abi: 4 }, base), base);
  for (const invalid of [{ version: 'beta' }, { commit: '../file' }, { integrity: 'abc' }, { abi: 3 }]) {
    assert.throws(() => validate({ ...pin, ...invalid }));
  }
  verify(pin, Buffer.from('v2'));
  assert.throws(() => verify(pin, Buffer.from('tampered')));
});

test('restore recovers all targets after partial swap, pin committed last', t => {
  const project = mkdtempSync(join(tmpdir(), 'extensions-test-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const stage = join(project, 'staging');
  const state = join(project, 'state.json');
  writeFileSync(state, '{"id":"old"}');
  const paths = ['server/src/extensions', 'client/src/extensions',
    'server/src/scripts/update-awg.sh', 'server/src/scripts/deploy-bridge.sh', 'server/dist', 'client/dist'];
  for (const [base, value] of [[project, 'old'], [stage, 'new']]) {
    for (const path of paths) {
      mkdirSync(join(base, path), { recursive: true });
      writeFileSync(join(base, path, value), value);
    }
  }
  rmSync(join(stage, 'client/dist'), { recursive: true });
  assert.throws(() => swap(project, stage, state, { id: 'new' }), { code: 'ENOENT' });
  assert.equal(JSON.parse(readFileSync(state)).id, 'old');
  restore(project, stage);
  restore(project, stage);
  for (const path of paths) {
    assert.ok(existsSync(join(project, path, 'old')));
    assert.ok(!existsSync(join(project, path, 'new')));
  }
});
