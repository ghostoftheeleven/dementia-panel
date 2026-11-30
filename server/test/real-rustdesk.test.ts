import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { shellQuote } from '../src/utils/net.js';

const SSH_PORT = 2222;
const SCRIPT = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/scripts/deploy-rustdesk.sh'), 'utf-8');

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { socket.destroy(); resolve(false); });
    socket.setTimeout(800, () => { socket.destroy(); resolve(false); });
  });
}

const available = await isPortOpen(SSH_PORT);

describe.skipIf(!available)('RustDesk Server на реальном Docker-узле', () => {
  const remoteTmp = `/tmp/dementia-rustdesk-test-${crypto.randomUUID()}`;
  const credentials = { host: '127.0.0.1', port: SSH_PORT, username: 'root', password: 'rootpass123' };
  let SshService: typeof import('../src/services/ssh.service.js').SshService;

  const ssh = (command: string, input?: string) => SshService.executeCommand(credentials, command, { input, timeoutMs: 120000 });
  const run = (mode: 'install' | 'status' | 'remove', pathPrefix = '') => {
    const command = `${pathPrefix ? `PATH=${shellQuote(pathPrefix)} ` : ''}RUSTDESK_MODE=${shellQuote(mode)} RUSTDESK_RELAY_HOST='127.0.0.1' bash -c 'script=$(cat); exec bash -c "$script" rustdesk'`;
    return ssh(command, SCRIPT);
  };

  beforeAll(async () => {
    SshService = (await import('../src/services/ssh.service.js')).SshService;
  });

  afterAll(async () => {
    try {
      await run('remove');
      await ssh(`rm -rf ${shellQuote(remoteTmp)}`);
    } catch {
      // Test node may be unavailable during teardown.
    }
  });

  it('cleans partially created containers and new state after hbbs startup fails', async () => {
    await run('remove');
    const bin = `${remoteTmp}/bin`;
    const state = `${remoteTmp}/containers`;
    const fakeDocker = `#!/bin/sh
state="$MOCK_DOCKER_STATE"
case "$1" in
  info|pull) exit 0 ;;
  container)
    [ "$2" = inspect ] || exit 1
    name="$3"
    [ "$3" = --format ] && name="$5"
    [ -f "$state/$name" ] || exit 1
    [ "$3" = --format ] && printf rustdesk
    exit 0
    ;;
  inspect)
    [ -f "$state/$4" ] || exit 1
    printf true
    ;;
  run)
    name=
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --name ]; then name="$2"; shift 2; else shift; fi
    done
    : > "$state/$name"
    if [ "$name" = dementia-rustdesk-hbbs ]; then echo 'simulated hbbs create failure' >&2; exit 1; fi
    printf fake-id
    ;;
  rm) rm -f "$state/$3" ;;
  *) exit 1 ;;
esac
`;
    const prepared = await ssh(`mkdir -p ${shellQuote(bin)} ${shellQuote(state)} && cat > ${shellQuote(`${bin}/docker`)} && chmod 700 ${shellQuote(`${bin}/docker`)}`, fakeDocker);
    expect(prepared.code, prepared.stderr).toBe(0);

    const result = await ssh(
      `MOCK_DOCKER_STATE=${shellQuote(state)} PATH=${shellQuote(`${bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`)} RUSTDESK_MODE='install' RUSTDESK_RELAY_HOST='127.0.0.1' bash -c 'script=$(cat); exec bash -c "$script" rustdesk'`,
      SCRIPT,
    );
    expect(result.code).not.toBe(0);
    const leftovers = await ssh(`find ${shellQuote(state)} -type f -print; test ! -e /opt/dementia-rustdesk && echo state-clean`);
    expect(leftovers.stdout.trim()).toBe('state-clean');
  }, 30000);

  it('rejects a TCP port conflict before creating containers or managed state', async () => {
    await run('remove');
    const pidFile = `${remoteTmp}/listener.pid`;
    const python = "import socket,time;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('0.0.0.0',21115));s.listen();time.sleep(120)";
    const started = await ssh(`mkdir -p ${shellQuote(remoteTmp)} && (nohup python3 -c ${shellQuote(python)} >/dev/null 2>&1 </dev/null & echo $! > ${shellQuote(pidFile)})`);
    expect(started.code, started.stderr).toBe(0);
    try {
      await vi.waitFor(async () => {
        const check = await ssh("ss -H -ltn | awk '$4 ~ /:21115$/ {print $4}'");
        expect(check.stdout.trim()).not.toBe('');
      }, { timeout: 5000 });

      const result = await run('install');
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('TCP-порт 21115 уже занят');
      const state = await ssh("test ! -e /opt/dementia-rustdesk && ! docker ps -a --format '{{.Names}}' | grep -Eq '^dementia-rustdesk-(hbbs|hbbr)$' && echo conflict-clean");
      expect(state.stdout.trim()).toBe('conflict-clean');
    } finally {
      await ssh(`kill "$(cat ${shellQuote(pidFile)})" 2>/dev/null || true; rm -f ${shellQuote(pidFile)}`);
    }

    const udpPidFile = `${remoteTmp}/udp-listener.pid`;
    const udpPython = "import socket,time;s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);s.bind(('0.0.0.0',21116));time.sleep(120)";
    await ssh(`(nohup python3 -c ${shellQuote(udpPython)} >/dev/null 2>&1 </dev/null & echo $! > ${shellQuote(udpPidFile)})`);
    try {
      await vi.waitFor(async () => {
        const check = await ssh("ss -H -lun | awk '$4 ~ /:21116$/ {print $4}'");
        expect(check.stdout.trim()).not.toBe('');
      }, { timeout: 5000 });
      const result = await run('install');
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('UDP-порт 21116 уже занят');
      const state = await ssh("test ! -e /opt/dementia-rustdesk && ! docker ps -a --format '{{.Names}}' | grep -Eq '^dementia-rustdesk-(hbbs|hbbr)$' && echo conflict-clean");
      expect(state.stdout.trim()).toBe('conflict-clean');
    } finally {
      await ssh(`kill "$(cat ${shellQuote(udpPidFile)})" 2>/dev/null || true; rm -f ${shellQuote(udpPidFile)}`);
    }
  }, 60000);

  it('waits for all required listeners and keeps the same key across reinstall', async () => {
    await run('remove');
    const first = await run('install');
    expect(first.code, first.stderr).toBe(0);
    const firstKey = first.stdout.match(/---DEMENTIA_RUSTDESK_OK---\r?\n([A-Za-z0-9+/=]+)/)?.[1];
    expect(firstKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);

    const second = await run('install');
    expect(second.code, second.stderr).toBe(0);
    const secondKey = second.stdout.match(/---DEMENTIA_RUSTDESK_OK---\r?\n([A-Za-z0-9+/=]+)/)?.[1];
    expect(secondKey).toBe(firstKey);

    const status = await run('status');
    expect(status.code, status.stderr).toBe(0);
    expect(status.stdout).toContain('hbbs=running');
    expect(status.stdout).toContain('hbbr=running');
    expect(status.stdout).toContain(`public_key=${firstKey}`);
    const listeners = await ssh("ss -H -ltn | awk '$4 ~ /:(21115|21116|21117)$/ {print $4}' | sort -u; ss -H -lun | awk '$4 ~ /:21116$/ {print $4}'");
    expect(listeners.stdout).toContain('21115');
    expect(listeners.stdout).toContain('21116');
    expect(listeners.stdout).toContain('21117');
  }, 180000);
});
