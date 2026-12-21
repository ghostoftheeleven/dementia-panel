import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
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
