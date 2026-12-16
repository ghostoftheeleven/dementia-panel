import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dataDir } from '../config.js';
import { panelEnv } from '../utils/env.js';
import { HttpError } from '../utils/http.js';
import { PANEL_VERSION, parseVersion, VersionService } from './version.service.js';
import { EventService } from './event.service.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Служба systemd, в которой идёт обновление: install.sh останавливает dementia.service, а эта продолжает работать */
export const UPDATE_UNIT = 'dementia-update';
/** Обновление, которое «идёт» дольше, считается прерванным (перезагрузка сервера, убитый процесс) */
const STALE_MS = 45 * 60 * 1000;
const LOG_TAIL_BYTES = 64 * 1024;
const LOG_TAIL_LINES = 300;

export type UpdateState = 'idle' | 'running' | 'success' | 'failed' | 'rolled_back';
const STATES: UpdateState[] = ['idle', 'running', 'success', 'failed', 'rolled_back'];

export interface UpdateStatus {
  /** Можно ли обновить панель из интерфейса; иначе reason — почему и что делать */
  available: boolean;
  reason: string | null;
  current: string;
  state: UpdateState;
  from: string | null;
  to: string | null;
  started_at: string | null;
  finished_at: string | null;
  message: string | null;
  log: string;
}

/** Каталог панели (клон git с install.sh): src/services и dist/services лежат на два уровня ниже server/ */
export const installDir = path.resolve(__dirname, '../../..');
export const updateStateDir = path.join(dataDir, 'update');
const statusFile = () => path.join(updateStateDir, 'status.json');
const logFile = () => path.join(updateStateDir, 'update.log');

// Платформа читается при каждом вызове, а не при загрузке модуля: тесты подменяют process.platform
const isWindows = () => process.platform === 'win32';
const updateScriptName = () => (isWindows() ? 'update-panel.ps1' : 'update-panel.sh');

function findScript(): string | null {
  const candidates = [
    path.resolve(__dirname, `../scripts/${updateScriptName()}`),
    path.resolve(installDir, `server/src/scripts/${updateScriptName()}`),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/** Windows PowerShell 5.1 по абсолютному пути: запускаться должен системный интерпретатор, а не случайный из PATH */
function powershellExe(): string {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
}

function findSystemdRun(): string | null {
  return ['/usr/bin/systemd-run', '/bin/systemd-run'].find((candidate) => fs.existsSync(candidate)) ?? null;
}

const isoOrNull = (value: unknown) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
const versionOrNull = (value: unknown) => (parseVersion(value) ? String(value) : null);

interface StoredStatus {
  state: UpdateState;
  from: string | null;
  to: string | null;
  started_at: string | null;
  finished_at: string | null;
  message: string | null;
}

const IDLE: StoredStatus = { state: 'idle', from: null, to: null, started_at: null, finished_at: null, message: null };

/** status.json пишет скрипт обновления; файл разбирается строго — в интерфейс попадают только поля известного формата */
function readStoredStatus(): StoredStatus {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(statusFile(), 'utf-8').replace(/^\uFEFF/, ''));
  } catch {
    return IDLE;
  }
  if (!raw || !STATES.includes(raw.state)) return IDLE;
  const status: StoredStatus = {
    state: raw.state,
    from: versionOrNull(raw.from),
    to: versionOrNull(raw.to),
    started_at: isoOrNull(raw.started_at),
    finished_at: isoOrNull(raw.finished_at),
    // oxlint-disable-next-line no-control-regex
    message: typeof raw.message === 'string' ? raw.message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500) : null,
  };
  if (status.state === 'running') {
    const started = status.started_at ? Date.parse(status.started_at) : 0;
    if (Date.now() - started > STALE_MS) {
      // «Прервано» записывается на диск: иначе файл навсегда остаётся running, а повторное чтение в start() снова
      // вернуло бы failed и позволило запустить второе обновление, пока первое ещё живо (зависший npm может
      // работать дольше STALE_MS) — два процесса писали бы один status.json и один update.log
      const stale: StoredStatus = {
        ...status, state: 'failed', finished_at: new Date().toISOString(),
        message: 'Обновление прервано (сервер перезагружен или процесс остановлен). Проверьте журнал',
      };
      writeStoredStatus(stale);
      return stale;
    }
  }
  return status;
}

function writeStoredStatus(status: StoredStatus) {
  fs.mkdirSync(updateStateDir, { recursive: true, mode: 0o700 });
  const tmp = `${statusFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(status) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, statusFile());
}

/** Последние строки журнала обновления без управляющих последовательностей терминала (цвета install.sh) */
function readLogTail(): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(logFile(), 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer
      .toString('utf-8')
      // oxlint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .replace(/\r(?!\n)/g, '\n')
      .trimEnd()
      .split(/\r?\n/);
    if (size > length) lines.shift(); // первая строка обрезана посередине
    return lines.slice(-LOG_TAIL_LINES).join('\n');
  } catch {
    return '';
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export class UpdateService {
  /**
   * Почему панель нельзя обновить из интерфейса (null — можно). Нужна установка install.sh/install.ps1: клон git, служба
   * (systemd от root / Windows через WinSW) и внешний запускатель (systemd-run / планировщик задач), чтобы обновление
   * пережило остановку службы панели.
   */
  static environmentProblem(): string | null {
    if (panelEnv('SELF_UPDATE') === '0') return 'Обновление из панели отключено (DEMENTIA_SELF_UPDATE=0 в server/.env)';
    if (isWindows()) {
      if (process.env.DEMENTIA_SERVICE !== 'winsw') return 'Панель запущена не службой Windows (install.ps1) — обновите её из PowerShell';
      if (!fs.existsSync(path.join(installDir, '.git')) || !fs.existsSync(path.join(installDir, 'install.ps1'))) {
        return `Каталог панели (${installDir}) не является клоном git — обновите панель командой установки из PowerShell`;
      }
      if (!fs.existsSync(powershellExe())) return 'Не найден Windows PowerShell — обновите панель из PowerShell';
      if (!findScript()) return 'Не найден скрипт обновления (server/dist/scripts/update-panel.ps1) — обновите панель из PowerShell';
      return null;
    }
    if (process.platform !== 'linux') return 'Обновление из панели работает на Linux (install.sh) и Windows (install.ps1), где панель установлена как служба';
    if (!process.env.INVOCATION_ID) return 'Панель запущена не службой systemd (install.sh) — обновите её из терминала';
    if (typeof process.getuid === 'function' && process.getuid() !== 0) return 'Служба панели работает не от root — обновите панель из терминала';
    if (!fs.existsSync(path.join(installDir, '.git')) || !fs.existsSync(path.join(installDir, 'install.sh'))) {
      return `Каталог панели (${installDir}) не является клоном git — обновите панель командой установки из терминала`;
    }
    if (!findSystemdRun()) return 'На сервере нет systemd-run — обновите панель из терминала';
    if (!findScript()) return 'Не найден скрипт обновления (server/dist/scripts/update-panel.sh) — обновите панель из терминала';
    return null;
  }

  static operation() {
    const { state, started_at, finished_at, to } = readStoredStatus();
    return state === 'idle' ? null : { kind: 'update', state, started_at, finished_at, to };
  }

  static getStatus(): UpdateStatus {
    const reason = this.environmentProblem();
    return { available: !reason, reason, current: PANEL_VERSION, ...readStoredStatus(), log: readLogTail() };
  }

  /** Два одновременных POST не должны пройти проверку «не running» до записи running — запуски сериализуются */
  private static startInProgress = false;

  /**
   * Запускает обновление до последнего релиза GitHub. Версия из запроса должна совпасть с последним релизом, который видит
   * панель: обновиться можно только на опубликованный релиз и только вперёд.
   */
  static async start(version: unknown): Promise<UpdateStatus> {
    const reason = this.environmentProblem();
    if (reason) throw new HttpError(409, reason);
    if (this.startInProgress) throw new HttpError(409, 'Обновление уже выполняется');
    this.startInProgress = true;
    try {
      return await this.startLocked(version);
    } finally {
      this.startInProgress = false;
    }
  }

  private static async startLocked(version: unknown): Promise<UpdateStatus> {
    if (readStoredStatus().state === 'running') throw new HttpError(409, 'Обновление уже выполняется');
    // Процесс обновления может быть жив, пока статус уже «прерван»: два процесса писали бы один status.json.
    // Проверка — лучшее усилие: systemctl/планировщик не ответил — не мешает запуску
    if (isWindows()) {
      try {
        const { stdout } = await execFileAsync(powershellExe(), [
          '-NoProfile', '-NonInteractive', '-Command',
          `(Get-ScheduledTask -TaskName 'DementiaPanelUpdate' -ErrorAction SilentlyContinue).State`,
        ], { timeout: 10000 });
        if (String(stdout).trim() === 'Running') {
          throw new HttpError(409, 'Процесс прошлого обновления ещё работает — дождитесь его завершения или перезапустите сервер');
        }
      } catch (err: any) {
        if (err instanceof HttpError) throw err;
      }
    } else {
      try {
        await execFileAsync('systemctl', ['is-active', '--quiet', UPDATE_UNIT], { timeout: 5000 });
        throw new HttpError(409, 'Процесс прошлого обновления ещё работает — дождитесь его завершения или перезапустите сервер');
      } catch (err: any) {
        if (err instanceof HttpError) throw err;
        // systemctl завершился с кодом «не активна» или недоступен — препятствия нет
      }
    }

    const info = await VersionService.getInfo();
    if (!info.check_enabled) throw new HttpError(409, 'Проверка обновлений отключена (DEMENTIA_UPDATE_CHECK=0) — обновите панель из терминала');
    if (!info.update_available || !info.latest) throw new HttpError(409, 'Установлена последняя версия панели');
    if (version !== info.latest) throw new HttpError(409, `Последняя версия панели — ${info.latest}. Обновите страницу`);
    const target = info.latest;

    // Копия скрипта: во время обновления git и сборка заменяют файлы в каталоге панели
    const source = findScript()!;
    fs.mkdirSync(updateStateDir, { recursive: true, mode: 0o700 });
    const runner = path.join(updateStateDir, updateScriptName());
    fs.copyFileSync(source, runner);
    if (!isWindows()) fs.chmodSync(runner, 0o700);

    const startedAt = new Date().toISOString();
    writeStoredStatus({ state: 'running', from: PANEL_VERSION, to: target, started_at: startedAt, finished_at: null, message: `Обновление до ${target}` });
    fs.writeFileSync(logFile(), '', { mode: 0o600 });
    try {
      await this.launch([runner, installDir, updateStateDir, target, PANEL_VERSION]);
    } catch (err: any) {
      const detail = String(err?.stderr || err?.message || 'ошибка запуска').trim().split('\n')[0].slice(0, 200);
      writeStoredStatus({
        state: 'failed', from: PANEL_VERSION, to: target, started_at: startedAt, finished_at: new Date().toISOString(),
        message: `Не удалось запустить обновление: ${detail}`,
      });
      throw new HttpError(500, `Не удалось запустить обновление: ${detail}`);
    }
    console.log(`[UPDATE] Запущено обновление панели ${PANEL_VERSION} → ${target} (служба ${UPDATE_UNIT})`);
    EventService.log('info', 'panel.update_started', `Запущено обновление панели ${PANEL_VERSION} → ${target}`);
    return this.getStatus();
  }

  /**
   * Процесс обновления не принадлежит службе панели и переживает её остановку: на Linux — отдельная служба systemd,
   * на Windows — запланированная задача DementiaPanelUpdate от SYSTEM. Задача выполняется планировщиком вне дерева
   * процессов WinSW, поэтому не завершается, когда install.ps1 останавливает службу dementia.
   */
  static async launch(args: string[]): Promise<void> {
    if (isWindows()) {
      const psq = (value: string) => `'${value.replace(/'/g, "''")}'`;
      for (const arg of args) {
        // Значения встраиваются в текст команды PowerShell: кавычки и управляющие символы сломали бы экранирование
        // oxlint-disable-next-line no-control-regex
        if (/["\u0000-\u001f\u007f]/.test(arg)) throw new Error('Недопустимые символы в параметрах обновления');
      }
      const ps = powershellExe();
      const [runner, dir, stateDir, target, from] = args;
      // Аргументы задачи разбирает командная строка Windows (CommandLineToArgvW), а не PowerShell: кавычки — только двойные
      const cmdq = (value: string) => `"${value}"`;
      const actionArgs = `-NoProfile -ExecutionPolicy Bypass -File ${cmdq(runner)} ${cmdq(dir)} ${cmdq(stateDir)} ${cmdq(target)} ${cmdq(from)}`;
      const script = [
        `$ErrorActionPreference = 'Stop'`,
        `$action = New-ScheduledTaskAction -Execute ${psq(ps)} -Argument ${psq(actionArgs)}`,
        `$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest`,
        `$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 1)`,
        `Register-ScheduledTask -TaskName 'DementiaPanelUpdate' -Action $action -Principal $principal -Settings $settings -Force | Out-Null`,
        `Start-ScheduledTask -TaskName 'DementiaPanelUpdate'`,
      ].join('; ');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      await execFileAsync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { timeout: 30000 });
      return;
    }
    await execFileAsync(findSystemdRun()!, [
      `--unit=${UPDATE_UNIT}`,
      '--collect',
      '--quiet',
      '--description=Dementia Panel update',
      '--setenv=HOME=/root',
      '/bin/bash',
      ...args,
    ], { timeout: 30000 });
  }
}
