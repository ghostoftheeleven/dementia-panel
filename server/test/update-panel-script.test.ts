import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Скрипт обновления панели из интерфейса (src/scripts/update-panel.sh) на настоящих git и bash: настоящий репозиторий с
 * тегами релизов, а вместо install.sh релиза — короткий install.sh, который делает то же, что и настоящий (ff-merge тега,
 * остановка службы, резервная копия БД, изменение БД новой версией, перезапуск). Подменены systemctl, npm и curl.
 * Полный путь с настоящим install.sh проверяет server/test/install/upgrade.sh.
 *
 * На Windows нужен bash из Git for Windows: TEST_BASH=C:/Program Files/Git/bin/bash.exe (иначе тесты пропускаются).
 */

const BASH = process.env.TEST_BASH || (process.platform === 'win32' ? '' : 'bash');
const script = path.resolve(__dirname, '../src/scripts/update-panel.sh');
const slash = (p: string) => p.replace(/\\/g, '/');
const ROLLBACK_TIMEOUT_MS = 120000;

// install.sh релиза в тестовом репозитории
const FAKE_INSTALL = `#!/bin/bash
set -e
[ -f "$STUB_DIR/early-fail" ] && { echo "нет сети"; exit 1; }
git -c safe.directory="$PWD" fetch --no-tags origin "+refs/tags/$PANEL_UPDATE_REF:refs/tags/$PANEL_UPDATE_REF"
git -c safe.directory="$PWD" merge --ff-only "refs/tags/$PANEL_UPDATE_REF"
systemctl stop velafall.service
mkdir -p data/backups
stamp=$(date +%Y%m%d-%H%M%S)
for db in velafall.db demension.db; do
  [ -f "data/$db" ] || continue
  manifest="data/backups/$db.$stamp.complete"
  printf 'dementia-db-backup-v1\\n' > "$manifest.tmp"
  for suffix in "" "-wal" "-shm"; do
    [ -f "data/$db$suffix" ] || continue
    backup="$db$suffix.$stamp"
    cp -a "data/$db$suffix" "data/backups/$backup"
    size=$(stat -c '%s' "data/backups/$backup")
    hash=$(sha256sum "data/backups/$backup" | awk '{print $1}')
    printf '%s %s %s\\n' "$backup" "$size" "$hash" >> "$manifest.tmp"
  done
  if [ ! -f "$STUB_DIR/incomplete-db-backup" ]; then mv "$manifest.tmp" "$manifest"; else rm -f "$manifest.tmp"; fi
done
if [ -f "$STUB_DIR/corrupt-db-backup" ]; then
  for manifest in data/backups/*.complete; do
    [ -f "$manifest" ] || continue
    backup=$(sed -n '2s/ .*//p' "$manifest")
    [ -n "$backup" ] && printf 'corrupted\n' >> "data/backups/$backup"
  done
fi
# Тот же контракт, что у настоящего install.sh: прежние dist и server/node_modules сохраняются
# в data/update-runtime до разрушительной части npm ci/сборки и атомарно помечаются complete.
if [ ! -f "$STUB_DIR/no-runtime-backup" ]; then
  rm -rf data/update-runtime.new data/update-runtime.previous
  mkdir -p data/update-runtime.new
  cp -a server/dist data/update-runtime.new/server-dist
  cp -a client/dist data/update-runtime.new/client-dist
  cp -a server/node_modules data/update-runtime.new/server-node_modules
  : > data/update-runtime.new/complete
  if [ -e data/update-runtime ]; then mv data/update-runtime data/update-runtime.previous; fi
  mv data/update-runtime.new data/update-runtime
  rm -rf data/update-runtime.previous
  if [ -f "$STUB_DIR/incomplete-runtime-backup" ]; then rm -f data/update-runtime/complete; fi
fi
# Новая версия при запуске переименовывает файл БД версий до v0.1.4
if [ -f data/demension.db ]; then mv data/demension.db data/velafall.db; fi
echo "migrated by $PANEL_UPDATE_REF" > data/velafall.db
if [ -f data/velafall.db-wal ]; then echo "migrated wal by $PANEL_UPDATE_REF" > data/velafall.db-wal; fi
if [ -f "$STUB_DIR/install-fail" ]; then
  # npm ci и сборка могли уйти в офлайн уже после удаления прежних node_modules/dist.
  rm -rf server/dist client/dist server/node_modules
  printf '\\033[0;31mсборка не удалась\\033[0m\\n'
  if [ -f "$STUB_DIR/restart-after-failure" ]; then systemctl start velafall.service; fi
  exit 1
fi
systemctl restart velafall.service
`;

const STUBS: Record<string, string> = {
  systemctl: `#!/bin/bash
echo "systemctl $*" >> "$STUB_DIR/calls.log"
case "$1" in
  stop) rm -f "$STUB_DIR/up" ;;
  start|restart) touch "$STUB_DIR/up" ;;
  is-active) [ -f "$STUB_DIR/up" ] ;;
esac
`,
  npm: `#!/bin/bash
echo "npm $*" >> "$STUB_DIR/calls.log"
[ ! -f "$STUB_DIR/npm-fail" ]
`,
  curl: `#!/bin/bash
echo "curl $*" >> "$STUB_DIR/calls.log"
[ -f "$STUB_DIR/up" ]
`,
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf-8' }).trim();

describe.skipIf(!BASH)('проверенный снимок БД в install.sh', () => {
  it('восстанавливает все файлы БД одного запуска и отклоняет повреждённый снимок', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'velafall-install-db-rollback-'));
    try {
      const installSh = fs.readFileSync(path.resolve(__dirname, '../../install.sh'), 'utf-8');
      const functionsStart = installSh.indexOf('write_db_backup_manifest()');
      const functionsEnd = installSh.indexOf('restore_stopped_service()', functionsStart);
      expect(functionsStart).toBeGreaterThanOrEqual(0);
      expect(functionsEnd).toBeGreaterThan(functionsStart);
      fs.writeFileSync(path.join(tmp, 'dbfuncs.sh'), installSh.slice(functionsStart, functionsEnd));
      const harness = path.join(tmp, 'harness.sh');
      fs.writeFileSync(harness, `#!/usr/bin/env bash
set -euo pipefail
TMP_ROOT="$1"
INSTALL_DIR="$TMP_ROOT/panel"
DATA_DIR="$INSTALL_DIR/data"
mkdir -p "$INSTALL_DIR/data/backups"
printf 'main-original' > "$INSTALL_DIR/data/velafall.db"
printf 'wal-original' > "$INSTALL_DIR/data/velafall.db-wal"
printf 'legacy-original' > "$INSTALL_DIR/data/demension.db"
. "$TMP_ROOT/dbfuncs.sh"
STAMP=20261216-010203
for db in velafall.db demension.db; do
  for suffix in "" "-wal" "-shm"; do
    [ -f "$INSTALL_DIR/data/$db$suffix" ] || continue
    cp -a "$INSTALL_DIR/data/$db$suffix" "$INSTALL_DIR/data/backups/$db$suffix.$STAMP"
  done
  write_db_backup_manifest "$INSTALL_DIR/data/backups" "$db" "$STAMP"
done
printf 'main-migrated' > "$INSTALL_DIR/data/velafall.db"
printf 'wal-migrated' > "$INSTALL_DIR/data/velafall.db-wal"
printf 'shm-migrated' > "$INSTALL_DIR/data/velafall.db-shm"
printf 'legacy-migrated' > "$INSTALL_DIR/data/demension.db"
restore_db_backups "$STAMP" velafall.db demension.db
[ "$(cat "$INSTALL_DIR/data/velafall.db")" = main-original ]
[ "$(cat "$INSTALL_DIR/data/velafall.db-wal")" = wal-original ]
[ ! -e "$INSTALL_DIR/data/velafall.db-shm" ]
[ "$(cat "$INSTALL_DIR/data/demension.db")" = legacy-original ]
printf 'corrupt' >> "$INSTALL_DIR/data/backups/velafall.db.$STAMP"
printf 'live-after-corrupt' > "$INSTALL_DIR/data/velafall.db"
if restore_db_backups "$STAMP" velafall.db demension.db; then
  echo 'повреждённый снимок принят' >&2
  exit 1
fi
[ "$(cat "$INSTALL_DIR/data/velafall.db")" = live-after-corrupt ]
`);
      const r = spawnSync(BASH, [harness, slash(tmp)], { encoding: 'utf-8' });
      expect(r.stderr + r.stdout).toBe('');
      expect(r.status).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!BASH)('скрипт обновления панели (update-panel.sh)', () => {
  let root: string;
  let origin: string;
  let installDir: string;
  let stateDir: string;
  let stubDir: string;
  const rev: Record<string, string> = {};

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'velafall-update-'));
    origin = path.join(root, 'origin.git');
    const seed = path.join(root, 'seed');
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'init', '-q', '-b', 'main', seed);
    fs.writeFileSync(path.join(seed, '.gitignore'), 'data/\nserver/.env\n');
    fs.writeFileSync(path.join(seed, 'install.sh'), FAKE_INSTALL);
    for (const version of ['1.0.0', '1.1.0']) {
      fs.writeFileSync(path.join(seed, 'package.json'), JSON.stringify({ name: 'velafall-panel', version }) + '\n');
      git(seed, 'add', '-A');
      git(seed, 'commit', '-q', '-m', `release ${version}`);
      git(seed, 'tag', `v${version}`);
      rev[`v${version}`] = git(seed, 'rev-parse', 'HEAD');
    }
    git(seed, 'push', '-q', origin, 'main', '--tags');
  });

  beforeEach(() => {
    const run = fs.mkdtempSync(path.join(root, 'run-'));
    installDir = path.join(run, 'panel');
    stateDir = path.join(installDir, 'data', 'update');
    stubDir = path.join(run, 'stubs');
    git(run, 'clone', '-q', origin, installDir);
    git(installDir, 'reset', '-q', '--hard', 'v1.0.0'); // установлена прежняя версия
    fs.mkdirSync(path.join(installDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(installDir, 'server'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'data', 'velafall.db'), 'ORIGINAL\n');
    fs.writeFileSync(path.join(installDir, 'server', '.env'), 'PORT=3999\nNODE_ENV=production\n');
    fs.mkdirSync(path.join(installDir, 'server', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'server', 'dist', 'index.js'), 'OLD_SERVER_DIST\n');
    fs.mkdirSync(path.join(installDir, 'client', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'client', 'dist', 'index.html'), 'OLD_CLIENT_DIST\n');
    fs.mkdirSync(path.join(installDir, 'server', 'node_modules', 'prod-dep'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'server', 'node_modules', 'prod-dep', 'index.js'), 'OLD_PROD_DEP\n');
    fs.mkdirSync(stubDir);
    for (const [name, body] of Object.entries(STUBS)) fs.writeFileSync(path.join(stubDir, name), body, { mode: 0o755 });
    fs.writeFileSync(path.join(stubDir, 'up'), ''); // панель работает
  });

  function update(target: string, from = 'v1.0.0') {
    // Подставные systemctl/npm/curl — первыми в PATH (cygpath переводит путь для bash из Git for Windows)
    const wrapper = 'STUB_DIR="$(cygpath -u "$STUB_DIR" 2>/dev/null || printf %s "$STUB_DIR")"; export STUB_DIR; export PATH="$STUB_DIR:$PATH"; exec bash "$@"';
    const result = spawnSync(BASH, ['-c', wrapper, 'update', slash(script), slash(installDir), slash(stateDir), target, from], {
      env: { ...process.env, STUB_DIR: slash(stubDir) },
      encoding: 'utf-8',
      timeout: 120000,
    });
    const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '');
    return {
      code: result.status,
      status: fs.existsSync(path.join(stateDir, 'status.json')) ? JSON.parse(read(path.join(stateDir, 'status.json'))) : null,
      log: read(path.join(stateDir, 'update.log')),
      calls: read(path.join(stubDir, 'calls.log')),
      head: git(installDir, 'rev-parse', 'HEAD'),
      db: read(path.join(installDir, 'data', 'velafall.db')),
      wal: read(path.join(installDir, 'data', 'velafall.db-wal')),
      legacyDb: read(path.join(installDir, 'data', 'demension.db')),
      serverDist: read(path.join(installDir, 'server', 'dist', 'index.js')),
      clientDist: read(path.join(installDir, 'client', 'dist', 'index.html')),
      prodDep: read(path.join(installDir, 'server', 'node_modules', 'prod-dep', 'index.js')),
      runtimeBackup: fs.existsSync(path.join(installDir, 'data', 'update-runtime')),
      up: fs.existsSync(path.join(stubDir, 'up')),
    };
  }

  it('обновляет до тега релиза: install.sh из нового релиза, состояние «успех», журнал', () => {
    const r = update('v1.1.0');
    expect(r.code).toBe(0);
    expect(r.status).toMatchObject({ state: 'success', from: 'v1.0.0', to: 'v1.1.0', message: 'Панель обновлена до v1.1.0' });
    expect(Date.parse(r.status.finished_at)).not.toBeNaN();
    expect(r.head).toBe(rev['v1.1.0']);
    expect(r.db).toBe('migrated by v1.1.0\n');
    expect(r.up).toBe(true);
    expect(r.log).toContain('=== Панель обновлена до v1.1.0');
    expect(r.calls).toContain('curl -fsS --max-time 2 http://127.0.0.1:3999/api/health');
    // Временная копия install.sh и снимок прежней сборки удалены только после успешной проверки
    expect(fs.existsSync(path.join(stateDir, 'install.sh'))).toBe(false);
    expect(r.runtimeBackup).toBe(false);
  });

  it('сбой после смены кода — offline-откат: прежний коммит, проверенная БД с WAL, прежние dist и production-зависимости', () => {
    fs.writeFileSync(path.join(installDir, 'data', 'velafall.db-wal'), 'ORIGINAL_WAL\n');
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    const r = update('v1.1.0');
    expect(r.code).toBe(1);
    expect(r.status).toMatchObject({ state: 'rolled_back', from: 'v1.0.0', to: 'v1.1.0' });
    expect(r.status.message).toContain('возвращена на v1.0.0');
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.db).toBe('ORIGINAL\n');
    expect(r.wal).toBe('ORIGINAL_WAL\n');
    expect(r.serverDist).toBe('OLD_SERVER_DIST\n');
    expect(r.clientDist).toBe('OLD_CLIENT_DIST\n');
    expect(r.prodDep).toBe('OLD_PROD_DEP\n');
    expect(r.calls).not.toContain('npm ci --prefix server');
    expect(r.calls).not.toContain('npm run build');
    expect(r.calls.trim().split('\n').filter((l) => l.startsWith('systemctl')).at(-1)).not.toContain('stop');
    expect(r.up).toBe(true);
    expect(r.runtimeBackup).toBe(false);
    expect(r.log).toContain('сборка не удалась');
    expect(r.log).toContain('без обращения в сеть');
    expect(r.log).toContain('БД восстановлена из проверенной резервной копии');
  }, ROLLBACK_TIMEOUT_MS);

  it('без снимка сборки откат пересобирает прежнюю версию; при сбое npm — состояние «не удалось», служба запускается', () => {
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    fs.writeFileSync(path.join(stubDir, 'no-runtime-backup'), '');
    fs.writeFileSync(path.join(stubDir, 'npm-fail'), '');
    const r = update('v1.1.0');
    expect(r.code).toBe(1);
    expect(r.status.state).toBe('failed');
    expect(r.status.message).toContain('откат не удались');
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.calls).toContain('npm ci --prefix server');
    expect(r.calls).toContain('systemctl start velafall.service');
    expect(r.up).toBe(true);
  }, ROLLBACK_TIMEOUT_MS);

  it('неполный снимок прежней сборки отвергается: откат не доверяет дереву без complete-маркера', () => {
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    fs.writeFileSync(path.join(stubDir, 'incomplete-runtime-backup'), '');
    fs.writeFileSync(path.join(stubDir, 'npm-fail'), '');

    const r = update('v1.1.0');

    expect(r.code).toBe(1);
    expect(r.status.state).toBe('failed');
    expect(r.log).toContain('Снимок прежней сборки недоступен');
    expect(r.calls).toContain('npm ci --prefix server'); // неполный снимок не использован — сработал запасной путь пересборки
  }, ROLLBACK_TIMEOUT_MS);

  it('откатывает несобираемый релиз, даже если установщик снова запустил службу', () => {
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    fs.writeFileSync(path.join(stubDir, 'restart-after-failure'), '');

    const r = update('v1.1.0');

    expect(r.code).toBe(1);
    expect(r.status).toMatchObject({ state: 'rolled_back', from: 'v1.0.0', to: 'v1.1.0' });
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.db).toBe('ORIGINAL\n');
    expect(r.calls).toContain('systemctl start velafall.service');
    expect(r.up).toBe(true);
  });

  it('install.sh упал до смены кода — откат не нужен, панель работает на прежней версии', () => {
    fs.writeFileSync(path.join(stubDir, 'early-fail'), '');
    const r = update('v1.1.0');
    expect(r.code).toBe(1);
    expect(r.status).toMatchObject({ state: 'failed', to: 'v1.1.0' });
    expect(r.status.message).toContain('код панели не менялся');
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.db).toBe('ORIGINAL\n');
    expect(r.calls).not.toContain('npm');
    expect(r.up).toBe(true);
  });

  it('релиза нет в репозитории — ничего не меняется', () => {
    const r = update('v9.9.9');
    expect(r.code).toBe(1);
    expect(r.status.state).toBe('failed');
    expect(r.status.message).toContain('Не удалось скачать релиз v9.9.9');
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.db).toBe('ORIGINAL\n');
    expect(r.calls).not.toContain('systemctl stop');
  });

  it('снимок БД без complete-манифеста не выбирается: живая БД не удаляется и не заменяется частями', () => {
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    fs.writeFileSync(path.join(stubDir, 'incomplete-db-backup'), '');

    const r = update('v1.1.0');

    expect(r.code).toBe(1);
    expect(r.status.state).toBe('failed');
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.db).toBe('migrated by v1.1.0\n'); // изменённая живая БД осталась на месте, а не заменена неполной копией
    expect(fs.existsSync(path.join(installDir, 'data', 'velafall.db'))).toBe(true);
    expect(r.log).toContain('Полная проверенная резервная копия БД');
    expect(r.up).toBe(true);
  }, ROLLBACK_TIMEOUT_MS);

  it('снимок БД с повреждённым файлом не проходит проверку SHA-256 и не подменяет живую БД', () => {
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    fs.writeFileSync(path.join(stubDir, 'corrupt-db-backup'), '');

    const r = update('v1.1.0');

    expect(r.code).toBe(1);
    expect(r.status.state).toBe('failed');
    expect(r.head).toBe(rev['v1.0.0']);
    expect(r.db).toBe('migrated by v1.1.0\n');
    expect(fs.existsSync(path.join(installDir, 'data', 'velafall.db'))).toBe(true);
    expect(r.log).toContain('Полная проверенная резервная копия БД');
  }, ROLLBACK_TIMEOUT_MS);

  it('откат с версии, где БД ещё называлась demension.db: восстанавливается файл с прежним именем', () => {
    // Установлена версия до переименования проекта (Demension): её БД — demension.db
    fs.renameSync(path.join(installDir, 'data', 'velafall.db'), path.join(installDir, 'data', 'demension.db'));
    fs.writeFileSync(path.join(stubDir, 'install-fail'), '');
    const r = update('v1.1.0');
    expect(r.status.state).toBe('rolled_back');
    expect(r.legacyDb).toBe('ORIGINAL\n');
    expect(fs.existsSync(path.join(installDir, 'data', 'velafall.db'))).toBe(false);
    expect(r.log).toContain('БД восстановлена из проверенной резервной копии demension.db.');
  }, ROLLBACK_TIMEOUT_MS);

  it('успешное обновление с версии, где БД называлась demension.db', () => {
    fs.renameSync(path.join(installDir, 'data', 'velafall.db'), path.join(installDir, 'data', 'demension.db'));
    const r = update('v1.1.0');
    expect(r.status.state).toBe('success');
    expect(r.db).toBe('migrated by v1.1.0\n');
    expect(r.legacyDb).toBe('');
  });

  it('версия не формата vX.Y.Z не принимается', () => {
    const r = update('main;touch pwned');
    expect(r.code).toBe(2);
    expect(r.status).toBeNull();
    expect(r.head).toBe(rev['v1.0.0']);
  });
});

describe('зеркальный Windows-контракт install.ps1/update-panel.ps1', () => {
  const root = path.resolve(__dirname, '../..');
  const installSh = fs.readFileSync(path.join(root, 'install.sh'), 'utf8');
  const installPs1 = fs.readFileSync(path.join(root, 'install.ps1'), 'utf8');
  const updatePs1 = fs.readFileSync(path.join(root, 'server/src/scripts/update-panel.ps1'), 'utf8');

  it('содержит тот же атомарный манифест БД, проверку SHA-256 и управляемый режим обновления', () => {
    for (const text of [installPs1, updatePs1]) {
      expect(text).toContain('dementia-db-backup-v1');
      expect(text).toContain('SHA256');
    }
    expect(installPs1).toContain('Move-Item -LiteralPath $manifestTmp -Destination $manifest -Force');
    expect(installPs1).toContain('VELAFALL_UPDATE_MANAGED');
    expect(updatePs1).toContain('Restore-DbBackup');
    expect(updatePs1).toContain('живая БД сохранена без замены');
  });

  it('содержит тот же complete-маркер снимка dist/server-node_modules и offline-откат без npm', () => {
    for (const text of [installPs1, updatePs1]) {
      // Каталог данных может быть вынесен (VELAFALL_DATA_DIR), поэтому путь строится от $DataDir
      expect(text).toContain("$RuntimeBackupDir = Join-Path $DataDir 'update-runtime'");
      expect(text).toContain('server-dist\\index.js');
      expect(text).toContain('client-dist\\index.html');
      expect(text).toContain('server-node_modules');
      expect(text).toContain('Test-RuntimeBackupComplete');
    }
    expect(installPs1).toContain('Save-RuntimeBackup');
    expect(updatePs1).toContain('production-зависимости восстановлены из снимка без обращения в сеть');
  });

  it('ручной откат install.sh/install.ps1 восстанавливает БД из проверенного снимка текущего запуска', () => {
    expect(installSh).toContain('DB_BACKUP_NAMES+=("$db_name")');
    expect(installSh).toContain('restore_db_backups "$DB_BACKUP_STAMP" "${DB_BACKUP_NAMES[@]}"');
    expect(installSh).toContain('Управляемое обновление откатывает update-panel.sh сам');
    expect(installSh).toContain('Прежняя служба не запущена автоматически');
    expect(installPs1).toContain('$script:DbBackupNames = $backupNames');
    expect(installPs1).toContain('Restore-DbBackups $script:DbBackupStamp $script:DbBackupNames');
    expect(installPs1).toContain('Управляемое обновление откатывает update-panel.ps1 сам');
    expect(installPs1).toContain('Прежняя служба не запущена автоматически');
  });

  it('install.ps1 сохраняет velafall.db и demension.db одним набором, без выхода после первой БД', () => {
    const start = installPs1.indexOf('$backupNames = @()');
    const end = installPs1.indexOf('# Только теперь снимок считается снимком этого запуска', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const backupLoop = installPs1.slice(start, end);
    expect(backupLoop).toContain("foreach ($dbName in @('velafall.db', 'dementia.db', 'demension.db'))");
    expect(backupLoop).toContain('$backupNames += $dbName');
    expect(backupLoop).not.toMatch(/^\s*break\s*$/m);
  });
});
