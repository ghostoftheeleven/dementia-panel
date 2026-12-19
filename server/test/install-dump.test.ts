import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it, expect } from 'vitest';

it('при переходе на схему 47 допускает только ожидаемые новые отпечатки хранилищ', () => {
  const dir = mkdtempSync(join(tmpdir(), 'panel-dump-'));
  const before = join(dir, 'before.json');
  const after = join(dir, 'after.json');
  const script = fileURLToPath(new URL('./install/compare-dumps.mjs', import.meta.url));
  const saved = { key: 'backup_provider', value: 'local' };
  const targets = ['local', 'webdav', 's3'].map(id => ({ key: `backup_${id}_destination`, value: 'b'.repeat(64) }));
  function compare(settings: typeof targets) {
    writeFileSync(after, JSON.stringify({ __user_version: 47, settings }));
    return spawnSync(process.execPath, [script, before, after], { encoding: 'utf8' });
  }
  try {
    writeFileSync(before, JSON.stringify({ __user_version: 7, settings: [saved] }));
    expect(compare([saved, ...targets]).status).toBe(0);
    expect(compare([saved, { ...targets[0], value: 'invalid' }]).status).toBe(1);
    expect(compare([saved, { ...targets[0], key: 'backup_unknown_destination' }]).status).toBe(1);
    expect(compare([{ ...saved, value: 'google' }, ...targets]).status).toBe(1);
    expect(compare(targets).status).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
