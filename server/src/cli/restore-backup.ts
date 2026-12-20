import { panelEnv } from '../utils/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importPanelArchive } from '../services/migration-import.service.js';

function parseDotEnvValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

function loadPanelDotEnv(): void {
  const cliDir = path.dirname(fileURLToPath(import.meta.url));
  const envFile = path.resolve(cliDir, '../../.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] === undefined) process.env[key] = parseDotEnvValue(rawValue);
  }
}

function decodeRecoveryKey(encoded: string): Buffer {
  const clean = encoded.trim();
  const key = Buffer.from(clean, 'base64');
  if (key.length !== 32 || key.toString('base64') !== clean) {
    throw new Error('Ключ восстановления должен содержать 32 байта в base64');
  }
  return key;
}

function readStdinText(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

async function main(): Promise<void> {
  loadPanelDotEnv();
  const [file, keyArg] = process.argv.slice(2);
  if (!file) {
    throw new Error('Использование: node server/dist/cli/restore-backup.js <архив> [ключ|-] (ключ лучше передать через VELAFALL_RECOVERY_KEY или stdin)');
  }

  let encodedKey: string;
  if (keyArg && keyArg !== '-') {
    console.error('Предупреждение: ключ восстановления в аргументе командной строки может остаться в истории shell и списке процессов; безопаснее использовать VELAFALL_RECOVERY_KEY или stdin.');
    encodedKey = keyArg;
  } else if (keyArg === '-') {
    encodedKey = readStdinText();
  } else {
    encodedKey = panelEnv('RECOVERY_KEY') ?? readStdinText();
  }
  if (!encodedKey.trim()) {
    throw new Error('Передайте ключ восстановления через VELAFALL_RECOVERY_KEY или stdin (либо вторым аргументом для совместимости)');
  }

  const key = decodeRecoveryKey(encodedKey);
  const archive = fs.readFileSync(file);
  const result = await importPanelArchive(archive, key, { replace: true, backupPrefix: 'pre-backup' });
  console.log(`Резервная копия от ${result.manifest.createdAt} восстановлена.`);
  if (result.backupDir) console.log(`Прежние данные сохранены: ${result.backupDir}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Не удалось восстановить резервную копию');
  process.exitCode = 1;
});
