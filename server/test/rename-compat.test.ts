import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { adoptLegacyDatabase } from '../src/config.js';
import { panelEnv } from '../src/utils/env.js';

/**
 * Проект переименован Demension → Velafall (v0.1.4). Уже работающие панели должны продолжить работать: прежний файл БД
 * подхватывается, переменные окружения со старыми именами читаются.
 */
describe('совместимость с прежним именем проекта (Demension)', () => {
  const dirs: string[] = [];
  const tmp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velafall-rename-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.DEMENTIA_UPDATE_CHECK;
    delete process.env.VELAFALL_UPDATE_CHECK;
    delete process.env.DEMENSION_UPDATE_CHECK;
  });

  it('demension.db с журналом WAL переименовывается в velafall.db', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'demension.db'), 'db');
    fs.writeFileSync(path.join(dir, 'demension.db-wal'), 'wal');
    adoptLegacyDatabase(dir);
    expect(fs.readFileSync(path.join(dir, 'velafall.db'), 'utf-8')).toBe('db');
    expect(fs.readFileSync(path.join(dir, 'velafall.db-wal'), 'utf-8')).toBe('wal');
    expect(fs.existsSync(path.join(dir, 'demension.db'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'demension.db-wal'))).toBe(false);
  });

  it('обновление v0.3.38 переносит весь набор SQLite ровно один раз', () => {
    const dir = tmp();
    const files = ['', '-wal', '-shm'];
    for (const suffix of files) fs.writeFileSync(path.join(dir, 'dementia.db' + suffix), 'original' + suffix);
    adoptLegacyDatabase(dir);
    adoptLegacyDatabase(dir);
    for (const suffix of files) {
      expect(fs.readFileSync(path.join(dir, 'velafall.db' + suffix), 'utf8')).toBe('original' + suffix);
      expect(fs.existsSync(path.join(dir, 'dementia.db' + suffix))).toBe(false);
    }
  });

  it('без прежнего файла ничего не меняется', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'velafall.db'), 'current');
    adoptLegacyDatabase(dir);
    expect(fs.readFileSync(path.join(dir, 'velafall.db'), 'utf-8')).toBe('current');
    expect(fs.existsSync(path.join(dir, 'backups'))).toBe(false);
  });

  it('есть оба файла (откат на версию до переименования): прежний побеждает, новый уходит в backups', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'velafall.db'), 'stale');
    fs.writeFileSync(path.join(dir, 'demension.db'), 'after-rollback');
    adoptLegacyDatabase(dir);
    expect(fs.readFileSync(path.join(dir, 'velafall.db'), 'utf-8')).toBe('after-rollback');
    const backups = fs.readdirSync(path.join(dir, 'backups'));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^velafall\.db\.superseded-/);
    expect(fs.readFileSync(path.join(dir, 'backups', backups[0]), 'utf-8')).toBe('stale');
  });

  it('переменные окружения: VELAFALL_* важнее, DEMENSION_* — запасной вариант', () => {
    expect(panelEnv('UPDATE_CHECK')).toBeUndefined();
    process.env.DEMENSION_UPDATE_CHECK = '0';
    expect(panelEnv('UPDATE_CHECK')).toBe('0');
    process.env.DEMENTIA_UPDATE_CHECK = 'previous';
    expect(panelEnv('UPDATE_CHECK')).toBe('previous');
    process.env.VELAFALL_UPDATE_CHECK = '1';
    expect(panelEnv('UPDATE_CHECK')).toBe('1');
  });
});
