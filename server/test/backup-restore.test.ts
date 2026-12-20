import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { AuthService } from '../src/services/auth.service.js';
import { PanelArchiveService } from '../src/services/panel-archive.service.js';
import { insertServer } from './helpers/db.js';
import { cleanupDataDirs, newDataDir, readDb } from './helpers/migration-cli.js';

function restore(args: string[], dataDir: string, options: { input?: string; env?: Record<string, string> } = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env, VELAFALL_DATA_DIR: dataDir, VELAFALL_SECRET_KEY: '', ...options.env };
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli/restore-backup.ts', ...args], {
      cwd: path.resolve(__dirname, '..'),
      env,
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    if (options.input !== undefined) child.stdin.end(options.input);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

let archive: Buffer;
let recoveryKey: string;
beforeAll(() => {
  initDatabase();
  AuthService.resetAdmin('backuprestore', 'BackupRestorePass-1');
  insertServer({ name: 'Backup node', host: '198.51.100.44', sshPassword: 'ssh-secret' });
  recoveryKey = crypto.randomBytes(32).toString('base64');
  archive = PanelArchiveService.create(Buffer.from(recoveryKey, 'base64'));
});
afterAll(() => cleanupDataDirs());

describe('восстановление резервной копии CLI', () => {
  it('восстанавливает БД и ключ, а перед заменой сохраняет прежние данные', async () => {
    const dir = newDataDir();
    const file = path.join(dir, 'copy.dpm');
    fs.writeFileSync(file, archive);
    const first = await restore([file, recoveryKey], dir);
    expect(first.status, first.stderr).toBe(0);
    expect(readDb<{ name: string }>(dir, 'SELECT name FROM servers')).toEqual([{ name: 'Backup node' }]);

    const second = await restore([file, recoveryKey], dir);
    expect(second.status, second.stderr).toBe(0);
    expect(fs.readdirSync(path.join(dir, 'backups')).some((name) => name.startsWith('pre-backup-'))).toBe(true);
  }, 120000);


  it('принимает ключ восстановления из stdin и предупреждает о небезопасном argv', async () => {
    const dir = newDataDir();
    const file = path.join(dir, 'copy.dpm');
    fs.writeFileSync(file, archive);
    const stdinResult = await restore([file, '-'], dir, { input: `${recoveryKey}\n` });
    expect(stdinResult.status, stdinResult.stderr).toBe(0);
    expect(readDb<{ name: string }>(dir, 'SELECT name FROM servers')).toEqual([{ name: 'Backup node' }]);

    const argvResult = await restore([file, recoveryKey], newDataDir());
    expect(argvResult.stderr).toContain('истории shell');
  }, 120000);

  it('принимает ключ из VELAFALL_RECOVERY_KEY', async () => {
    const dir = newDataDir();
    const file = path.join(dir, 'copy.dpm');
    fs.writeFileSync(file, archive);
    const result = await restore([file], dir, { env: { VELAFALL_RECOVERY_KEY: recoveryKey } });
    expect(result.status, result.stderr).toBe(0);
    expect(readDb<{ name: string }>(dir, 'SELECT name FROM servers')).toEqual([{ name: 'Backup node' }]);
  }, 120000);

  it('загружает server/.env для проверки VELAFALL_SECRET_KEY и не перезаписывает уже заданные переменные', async () => {
    const dir = newDataDir();
    const file = path.join(dir, 'copy.dpm');
    fs.writeFileSync(file, archive);
    const envFile = path.resolve(__dirname, '../.env');
    const previous = fs.existsSync(envFile) ? fs.readFileSync(envFile) : null;
    try {
      const wrongPanelKey = crypto.randomBytes(32).toString('base64');
      fs.writeFileSync(envFile, `VELAFALL_SECRET_KEY=${wrongPanelKey}\n`);
      const loaded = await restore([file], dir, {
        input: `${recoveryKey}\n`,
        env: { VELAFALL_SECRET_KEY: undefined as unknown as string },
      });
      expect(loaded.status).toBe(1);
      expect(loaded.stderr).toContain('VELAFALL_SECRET_KEY');
    } finally {
      if (previous) fs.writeFileSync(envFile, previous);
      else fs.rmSync(envFile, { force: true });
    }
  }, 120000);

  it('не меняет данные при неверном ключе', async () => {
    const dir = newDataDir();
    const file = path.join(dir, 'copy.dpm');
    fs.writeFileSync(file, archive);
    const result = await restore([file, crypto.randomBytes(32).toString('base64')], dir);
    expect(result.status).toBe(1);
    expect(fs.existsSync(path.join(dir, 'velafall.db'))).toBe(false);
  }, 120000);
});
