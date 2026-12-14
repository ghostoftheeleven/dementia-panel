import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../config.js';

export async function checkRestore(archive: Buffer, key: Buffer) {
  const dir = await mkdtemp(path.join(dataDir, 'restore-check-'));
  try {
    await writeFile(path.join(dir, 'archive.dpm'), archive, { mode: 0o600 });
    const source = import.meta.url.endsWith('.ts');
    const runner = fileURLToPath(new URL(source ? '../cli/check-restore.ts' : '../cli/check-restore.js', import.meta.url));
    const args = source ? ['--import', import.meta.resolve('tsx'), runner] : [runner];
    await new Promise<void>((resolve, reject) => {
      const child = execFile(process.execPath, args, {
        cwd: dir, timeout: 120_000, windowsHide: true,
        env: { DEMENTIA_DATA_DIR: dir, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
      }, err => err ? reject(new Error('Пробное восстановление не удалось. Проверьте версию панели и свободное место')) : resolve());
      child.stdin?.on('error', () => { /* Результат проверяем по завершению процесса */ });
      child.stdin?.end(key);
    });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
