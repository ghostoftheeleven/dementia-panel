import { panelEnv } from '../utils/env.js';
// Дочерний процесс без HTTP, плагинов и фоновых циклов. Ключ приходит только по stdin.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dbFile, dataDir } from '../config.js';
import { importPanelArchive } from '../services/migration-import.service.js';

async function check() {
  if (dataDir !== process.cwd() || !panelEnv('DATA_DIR')) throw new Error('Нужен временный каталог');
  const key = readFileSync(0);
  if (key.length !== 32) throw new Error('Некорректный ключ');
  await importPanelArchive(readFileSync('archive.dpm'), key);
  const restored = new DatabaseSync(dbFile, { readOnly: true });
  try {
    if (restored.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('Ошибка SQLite');
  } finally {
    restored.close();
  }
}

check().catch(() => { process.exitCode = 1; });
