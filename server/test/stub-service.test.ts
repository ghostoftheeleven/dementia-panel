import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stubInstallScript, stubRemoveScript } from '../src/services/stub.service.js';

const POSIX = process.platform !== 'win32';
const POSIX_ONLY = ' [только Linux/macOS: нужен POSIX shell]';

function runShell(script: string, bin: string) {
  try {
    const stdout = execFileSync('sh', ['-c', script], {
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err: any) {
    return { code: err.status as number, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
  }
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-stub-'));
  const bin = path.join(root, 'bin');
  const state = path.join(root, 'state');
  const dir = path.join(root, 'stub-dir');
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'dirpath'), dir);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
STATE='${state}'
echo "$*" >> "$STATE/docker.log"
if [ "$1" = info ]; then exit 0; fi
if [ "$1" = container ] && [ "$2" = inspect ]; then [ -f "$STATE/container-exists" ]; exit $?
elif [ "$1" = inspect ]; then
  [ -f "$STATE/container-exists" ] || exit 1
  case "$3" in
    *Config.Labels*) cat "$STATE/label" 2>/dev/null || printf '<no value>\\n' ;;
    *Mounts*) cat "$STATE/mounts" 2>/dev/null ;;
  esac
  exit 0
elif [ "$1" = rm ]; then rm -f "$STATE/container-exists"; exit 0
elif [ "$1" = run ]; then
  touch "$STATE/container-exists" "$STATE/listening"
  printf probe-stub > "$STATE/label"
  exit 0
elif [ "$1" = logs ]; then exit 0
fi
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ss'), `#!/bin/sh
if [ -f '${state}/listening' ]; then
  port=$(cat '${dir}/port' 2>/dev/null || echo 31111)
  echo "tcp LISTEN 0 128 0.0.0.0:$port 0.0.0.0:*"
  echo "udp UNCONN 0 0 0.0.0.0:$port 0.0.0.0:*"
fi
`, { mode: 0o755 });
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, bin, state, dir, cleanup };
}

function markForeign(state: string, mountSource = '/srv/foreign') {
  fs.writeFileSync(path.join(state, 'container-exists'), '');
  fs.writeFileSync(path.join(state, 'mounts'), `${mountSource} /data\n`);
}

function markStubFiles(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of ['page.html', 'handler.sh', 'run.sh']) fs.writeFileSync(path.join(dir, file), '');
}

describe.skipIf(!POSIX)('владение контейнером заглушки' + POSIX_ONLY, () => {
  it('установка не удаляет чужой контейнер dementia-probe и не трогает каталог', () => {
    const f = fixture();
    try {
      markForeign(f.state);
      const result = runShell(stubInstallScript([31111], 'token', f.dir), f.bin);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('не создан панелью');
      expect(fs.readFileSync(path.join(f.state, 'docker.log'), 'utf8')).not.toContain('rm -f');
      expect(fs.existsSync(f.dir)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it('установка принимает прежнюю заглушку по монтированию каталога и пересоздаёт её с меткой панели', () => {
    const f = fixture();
    try {
      markForeign(f.state, f.dir);
      const result = runShell(stubInstallScript([31111], 'token', f.dir), f.bin);
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('---STUB_PORT 31111');
      const log = fs.readFileSync(path.join(f.state, 'docker.log'), 'utf8');
      expect(log.indexOf('rm -f')).toBeGreaterThanOrEqual(0);
      expect(log.indexOf('rm -f')).toBeLessThan(log.indexOf('run -d'));
      expect(log).toContain('--label io.dementia-panel.managed=probe-stub');
    } finally {
      f.cleanup();
    }
  });

  it('teardown не удаляет чужой контейнер и каталог, а свою прежнюю заглушку удаляет', () => {
    const foreign = fixture();
    try {
      markForeign(foreign.state);
      markStubFiles(foreign.dir);
      const result = runShell(stubRemoveScript(foreign.dir), foreign.bin);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('не создан панелью');
      expect(fs.existsSync(foreign.dir)).toBe(true);
      expect(fs.readFileSync(path.join(foreign.state, 'docker.log'), 'utf8')).not.toContain('rm -f');
    } finally {
      foreign.cleanup();
    }

    const owned = fixture();
    try {
      markForeign(owned.state, owned.dir);
      markStubFiles(owned.dir);
      const result = runShell(stubRemoveScript(owned.dir), owned.bin);
      expect(result).toMatchObject({ code: 0, stderr: '' });
      expect(fs.existsSync(path.join(owned.state, 'container-exists'))).toBe(false);
      expect(fs.existsSync(owned.dir)).toBe(false);
    } finally {
      owned.cleanup();
    }
  });

  it('teardown удаляет каталог только с файлами заглушки, когда контейнера нет', () => {
    const owned = fixture();
    try {
      markStubFiles(owned.dir);
      expect(runShell(stubRemoveScript(owned.dir), owned.bin).code).toBe(0);
      expect(fs.existsSync(owned.dir)).toBe(false);
    } finally {
      owned.cleanup();
    }

    const foreign = fixture();
    try {
      fs.mkdirSync(foreign.dir, { recursive: true });
      fs.writeFileSync(path.join(foreign.dir, 'important.txt'), 'keep');
      expect(runShell(stubRemoveScript(foreign.dir), foreign.bin).code).toBe(0);
      expect(fs.existsSync(path.join(foreign.dir, 'important.txt'))).toBe(true);
    } finally {
      foreign.cleanup();
    }
  });
});
