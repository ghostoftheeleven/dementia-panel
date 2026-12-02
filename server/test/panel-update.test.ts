import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { MigrationService } from '../src/services/migration.service.js';
import { installDir, UpdateService, updateStateDir } from '../src/services/update.service.js';
import { PANEL_VERSION, parseVersion, RELEASES_REPO, VersionService } from '../src/services/version.service.js';
import { createAdminApi } from './helpers/api.js';
import { execFile } from 'node:child_process';

// update.service.ts захватывает promisify(execFile) при загрузке модуля: подменить execFile позже через spyOn нельзя
// (пространство имён node:child_process заморожено), поэтому модуль подменяется целиком — с настоящим execFile по умолчанию
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const mock = vi.fn((...args: any[]) => (actual.execFile as any)(...args));
  // promisify(execFile) в node даёт {stdout, stderr} через символ — у обёртки-vi.fn символа нет, контракт воспроизводится вручную
  (mock as any)[promisify.custom] = (file: any, args: any, options: any) =>
    new Promise((resolve, reject) => {
      mock(file, args, options, (err: any, stdout: any, stderr: any) =>
        err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr }));
    });
  return { ...actual, execFile: mock };
});
import { startTestServer } from './test-app.js';

/**
 * Обновление панели из интерфейса: API /api/version/update и UpdateService. Сам запуск (systemd-run) подменяется,
 * скрипт обновления проверяется отдельно — update-panel-script.test.ts.
 */

const newer = (() => {
  const p = parseVersion(PANEL_VERSION)!;
  return `v${p[0]}.${p[1]}.${p[2] + 1}`;
})();

function stubGithub(tag: string) {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).startsWith('https://api.github.com/')) {
      const body = { tag_name: tag, html_url: `https://github.com/${RELEASES_REPO}/releases/tag/${tag}`, published_at: '2026-10-25T10:00:00Z' };
      return new Response(JSON.stringify(body), { status: 200 });
    }
    return realFetch(input, init);
  });
}

const statusFile = () => path.join(updateStateDir, 'status.json');
const writeStatus = (status: unknown) => {
  fs.mkdirSync(updateStateDir, { recursive: true });
  fs.writeFileSync(statusFile(), typeof status === 'string' ? status : JSON.stringify(status));
};

describe('обновление панели из интерфейса (/api/version/update)', () => {
  let env: Awaited<ReturnType<typeof startTestServer>>;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'admin_update');
  });
  afterAll(async () => {
    await env.close();
  });
  const realPlatform = process.platform;
  beforeEach(() => {
    // Ветка Linux/Windows выбирается при вызове: этот набор проверяет Linux-установку независимо от машины разработчика
    Object.defineProperty(process, 'platform', { value: 'linux' });
    VersionService.resetCache();
    fs.rmSync(updateStateDir, { recursive: true, force: true });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    vi.restoreAllMocks();
    delete process.env.DEMENTIA_SELF_UPDATE;
  });

  it('только для администратора', async () => {
    expect((await env.request('/api/version/update')).status).toBe(401);
    expect((await env.request('/api/version/update', { method: 'POST' })).status).toBe(401);
  });

  it('без установки install.sh (не служба systemd) обновление недоступно и объясняется почему', async () => {
    const saved = process.env.INVOCATION_ID;
    delete process.env.INVOCATION_ID;
    try {
      const launch = vi.spyOn(UpdateService, 'launch').mockResolvedValue();
      const status = await admin.api('/api/version/update');
      expect(status.status).toBe(200);
      expect(status.body).toMatchObject({ available: false, current: PANEL_VERSION, state: 'idle', log: '' });
      expect(status.body.reason).toMatch(/терминал|install.sh/);

      const res = await admin.api('/api/version/update', 'POST', { version: newer });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(status.body.reason);
      expect(launch).not.toHaveBeenCalled();
    } finally {
      if (saved !== undefined) process.env.INVOCATION_ID = saved;
    }
  });

  it('DEMENTIA_SELF_UPDATE=0 отключает обновление из панели', () => {
    process.env.DEMENTIA_SELF_UPDATE = '0';
    expect(UpdateService.environmentProblem()).toMatch(/DEMENTIA_SELF_UPDATE=0/);
  });

  it('запускает обновление до последнего релиза отдельной службой и показывает, что оно идёт', async () => {
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    const launch = vi.spyOn(UpdateService, 'launch').mockResolvedValue();
    stubGithub(newer);

    const res = await admin.api('/api/version/update', 'POST', { version: newer });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: true, state: 'running', from: PANEL_VERSION, to: newer, finished_at: null });

    expect(launch).toHaveBeenCalledTimes(1);
    const [runner, dir, stateDir, target, from] = launch.mock.calls[0][0];
    expect([dir, stateDir, target, from]).toEqual([installDir, updateStateDir, newer, PANEL_VERSION]);
    // Скрипт запускается из копии в каталоге данных: git и сборка заменяют файлы панели во время обновления
    expect(runner).toBe(path.join(updateStateDir, 'update-panel.sh'));
    expect(fs.readFileSync(runner, 'utf-8')).toContain('PANEL_UPDATE_REF');

    // Второй запуск, пока идёт первый, отклоняется
    const again = await admin.api('/api/version/update', 'POST', { version: newer });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('уже выполняется');
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('установлена последняя версия — обновлять нечего', async () => {
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    const launch = vi.spyOn(UpdateService, 'launch').mockResolvedValue();
    stubGithub(PANEL_VERSION);
    const res = await admin.api('/api/version/update', 'POST', { version: PANEL_VERSION });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('последняя версия');
    expect(launch).not.toHaveBeenCalled();
  });

  it('обновиться можно только на последний релиз, который видит панель', async () => {
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    const launch = vi.spyOn(UpdateService, 'launch').mockResolvedValue();
    stubGithub(newer);
    for (const version of ['v99.0.0', 'main', '; rm -rf /', undefined]) {
      const res = await admin.api('/api/version/update', 'POST', { version });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain(newer);
    }
    expect(launch).not.toHaveBeenCalled();
  });

  it('проверка обновлений отключена — обновление из панели не запускается', async () => {
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    const launch = vi.spyOn(UpdateService, 'launch').mockResolvedValue();
    process.env.DEMENTIA_UPDATE_CHECK = '0';
    try {
      const res = await admin.api('/api/version/update', 'POST', { version: newer });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain('DEMENTIA_UPDATE_CHECK=0');
      expect(launch).not.toHaveBeenCalled();
    } finally {
      delete process.env.DEMENTIA_UPDATE_CHECK;
    }
  });

  it('ошибка запуска systemd-run — состояние «не удалось», панель продолжает работать', async () => {
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    vi.spyOn(UpdateService, 'launch').mockRejectedValue(Object.assign(new Error('fail'), { stderr: 'Failed to start transient service unit\nmore' }));
    stubGithub(newer);

    const res = await admin.api('/api/version/update', 'POST', { version: newer });
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Не удалось запустить обновление: Failed to start transient service unit');
    const status = await admin.api('/api/version/update');
    expect(status.body).toMatchObject({ state: 'failed', to: newer });
    expect(status.body.finished_at).not.toBeNull();
  });

  it('во время переноса панели обновление не запускается', async () => {
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    const launch = vi.spyOn(UpdateService, 'launch').mockResolvedValue();
    vi.spyOn(MigrationService, 'getState').mockReturnValue('exporting');
    stubGithub(newer);
    const res = await admin.api('/api/version/update', 'POST', { version: newer });
    expect(res.status).toBe(423);
    expect(launch).not.toHaveBeenCalled();
  });

  it('файл состояния разбирается строго; зависшее обновление считается прерванным', async () => {
    writeStatus('не json');
    expect(UpdateService.getStatus()).toMatchObject({ state: 'idle', from: null, to: null });

    writeStatus({ state: 'hacked', to: newer });
    expect(UpdateService.getStatus().state).toBe('idle');

    writeStatus({ state: 'rolled_back', from: PANEL_VERSION, to: 'v1.2.3"<b>', started_at: 'вчера', finished_at: '2026-10-25T10:00:00Z', message: 'строка\nвторая\u001b[31m' });
    expect(UpdateService.getStatus()).toMatchObject({
      state: 'rolled_back', from: PANEL_VERSION, to: null, started_at: null, finished_at: '2026-10-25T10:00:00.000Z', message: 'строка вторая [31m',
    });

    writeStatus({ state: 'running', from: PANEL_VERSION, to: newer, started_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
    const stale = UpdateService.getStatus();
    expect(stale.state).toBe('failed');
    expect(stale.message).toContain('прервано');

    writeStatus({ state: 'running', from: PANEL_VERSION, to: newer, started_at: new Date().toISOString() });
    expect(UpdateService.getStatus().state).toBe('running');
  });

  it('журнал обновления отдаётся без цветовых кодов терминала и только последними строками', async () => {
    fs.mkdirSync(updateStateDir, { recursive: true });
    const lines = Array.from({ length: 500 }, (_, i) => `\x1b[0;32mстрока ${i}\x1b[0m`);
    fs.writeFileSync(path.join(updateStateDir, 'update.log'), lines.join('\n') + '\n');
    const { log } = (await admin.api('/api/version/update')).body;
    const out = log.split('\n');
    expect(out).toHaveLength(300);
    expect(out[0]).toBe('строка 200');
    expect(out.at(-1)).toBe('строка 499');
    expect(log).not.toContain('\x1b');
  });
});
describe('обновление панели на Windows (win32)', () => {
  // Платформа читается при каждом вызове: ветка win32 проверяется подменой process.platform
  const realPlatform = process.platform;

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    fs.rmSync(updateStateDir, { recursive: true, force: true });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    vi.restoreAllMocks();
    delete process.env.DEMENTIA_SERVICE;
  });

  it('без DEMENTIA_SERVICE=winsw обновление недоступно с объяснением про PowerShell', () => {
    expect(UpdateService.environmentProblem()).toContain('Панель запущена не службой Windows (install.ps1)');
  });

  it('признаки установки install.ps1 на месте — обновление доступно', () => {
    process.env.DEMENTIA_SERVICE = 'winsw';
    const whitelisted = new Set([
      path.join(installDir, '.git'),
      path.join(installDir, 'install.ps1'),
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'),
    ]);
    const realExists = fs.existsSync;
    vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      const sp = String(p);
      if (whitelisted.has(sp) || sp.endsWith('update-panel.ps1')) return true;
      return realExists(p);
    });
    expect(UpdateService.environmentProblem()).toBeNull();
  });

  it('launch регистрирует запланированную задачу DementiaPanelUpdate через powershell.exe', async () => {
    const calls: any[] = [];
    vi.mocked(execFile).mockImplementation((...args: any[]) => {
      calls.push(args);
      const cb = args[args.length - 1];
      if (typeof cb === 'function') cb(null, '', '');
      return {} as any;
    });

    await UpdateService.launch(["C:\\state\\update-panel.ps1", "C:\\panel's", 'C:\\state', 'v9.9.9', 'v9.9.8']);
    expect(calls).toHaveLength(1);
    const [exe, argv] = calls[0];
    expect(String(exe)).toMatch(/powershell\.exe$/);
    expect(argv.slice(0, 4)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']);
    expect(argv[4]).toBe('-EncodedCommand');
    const script = Buffer.from(argv[5], 'base64').toString('utf16le');
    expect(script).toContain('Register-ScheduledTask');
    expect(script).toContain("'DementiaPanelUpdate'");
    expect(script).toContain('S-1-5-18');
    expect(script).toContain('update-panel.ps1');
    expect(script).toContain('v9.9.9');
    expect(script).toContain('v9.9.8');
    // Аргументы -File разбирает командная строка Windows: пути в двойных кавычках; апостроф удваивается только как часть PS-литерала -Argument
    expect(script).toContain(String.raw`-File "C:\state\update-panel.ps1" "C:\panel''s" "C:\state" "v9.9.9" "v9.9.8"`);
    expect(script).not.toMatch(/-File '/);
    // Кавычки и управляющие символы в параметрах отклоняются — они сломали бы экранирование
    await expect(UpdateService.launch(['x', 'y"z', 's', 'v1.0.1', 'v1.0.0'])).rejects.toThrow('Недопустимые символы');
  });

  it('запущенная задача прошлого обновления — start() отвечает 409', async () => {
    process.env.DEMENTIA_SERVICE = 'winsw';
    vi.mocked(execFile).mockImplementation((...args: any[]) => {
      const argv = args[1] as string[];
      const cb = args[args.length - 1];
      const isQuery = Array.isArray(argv) && argv.some((a) => String(a).includes('Get-ScheduledTask'));
      if (typeof cb === 'function') cb(null, isQuery ? 'Running\r\n' : '', '');
      return {} as any;
    });
    vi.spyOn(UpdateService, 'environmentProblem').mockReturnValue(null);
    vi.spyOn(UpdateService, 'launch').mockResolvedValue();
    stubGithub(newer);

    await expect(UpdateService.start(newer)).rejects.toThrow('ещё работает');
  });

  it('status.json с BOM разбирается', () => {
    fs.mkdirSync(updateStateDir, { recursive: true });
    const json = JSON.stringify({ state: 'success', from: PANEL_VERSION, to: newer, started_at: '2026-12-02T10:00:00Z', finished_at: '2026-12-02T10:05:00Z', message: 'ok' });
    fs.writeFileSync(path.join(updateStateDir, 'status.json'), '\uFEFF' + json);
    expect(UpdateService.getStatus()).toMatchObject({ state: 'success', to: newer });
  });
});
