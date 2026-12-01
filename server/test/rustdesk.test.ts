import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { RustdeskService } from '../src/services/rustdesk.service.js';
import { createAdminApi } from './helpers/api.js';
import { stubSsh } from './helpers/ssh-stub.js';
import { startTestServer } from './test-app.js';

let env: Awaited<ReturnType<typeof startTestServer>>;
let admin: ReturnType<typeof createAdminApi>;

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'rustdesk');
});

afterAll(async () => {
  await env.close();
});

afterEach(() => vi.restoreAllMocks());

let hostCounter = 0;
const addServer = async (host = `rustdesk-${++hostCounter}.example.com`) => {
  const response = await admin.api('/api/servers', 'POST', { name: 'RustDesk node', host, ssh_password: 'rustdesk-test-password' });
  expect(response.status).toBe(201);
  return response.body as { id: number; host: string };
};
const publicKey = Buffer.alloc(32, 23).toString('base64');
const statusOutput = (hbbs = 'running', hbbr = 'running', key = publicKey) =>
  `---DEMENTIA_RUSTDESK_STATUS---\nhbbs=${hbbs}\nhbbr=${hbbr}\npublic_key=${key}\n---END_DEMENTIA_RUSTDESK_STATUS---\n`;

describe('RustDesk Server API', () => {
  it('refreshes status via SSH, persists the public key, and formats IPv6 relay addresses', async () => {
    const server = await addServer('2001:db8::20');
    const ssh = stubSsh(() => ({ stdout: statusOutput() }));

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'running', hbbs: 'running', hbbr: 'running', id_server: server.host,
      relay_server: '[2001:db8::20]:21117', public_key: publicKey,
    });
    expect(ssh.calls).toHaveLength(1);
    expect(ssh.calls[0].command).toContain("RUSTDESK_MODE='status'");
    expect(ssh.calls[0].input).toContain('rustdesk/rustdesk-server:latest');
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: publicKey });
    expect((await admin.api(`/api/servers/${server.id}`)).body.rustdesk_public_key).toBe(publicKey);
  });

  it('installs both containers independently of the VPN protocol and stores only the returned public key', async () => {
    const server = await addServer();
    const ssh = stubSsh(() => ({ stdout: `installation log\n---DEMENTIA_RUSTDESK_OK---\n${publicKey}\n` }));

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`, 'POST');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'running', hbbs: 'running', hbbr: 'running', public_key: publicKey });
    expect(ssh.calls[0].command).toContain("RUSTDESK_MODE='install'");
    expect(ssh.calls[0].command).toContain("RUSTDESK_RELAY_HOST='rustdesk-1.example.com'");
    expect(ssh.calls[0].input).toContain('rustdesk/rustdesk-server:latest');
    expect(ssh.calls[0].input).toContain('--network host');
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: publicKey });
  });

  it('clears a stale persisted public key when status confirms both containers are missing', async () => {
    const server = await addServer();
    db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(publicKey, server.id);
    stubSsh(() => ({ stdout: statusOutput('missing', 'missing', '-') }));

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'not_installed', public_key: null });
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: null });
  });

  it('rejects malformed keys from the remote node without saving them', async () => {
    const server = await addServer();
    stubSsh(() => ({ stdout: '---DEMENTIA_RUSTDESK_OK---\nnot-a-key\n' }));

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`, 'POST');

    expect(response.status).toBe(502);
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: null });
  });

  it('reconciles a stale key after a reachable install failure', async () => {
    const server = await addServer();
    db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(publicKey, server.id);
    const ssh = stubSsh((call) => call.command.includes("RUSTDESK_MODE='install'")
      ? { code: 1, stderr: 'TCP-порт 21116 уже занят' }
      : { stdout: statusOutput('missing', 'missing', '-') });

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`, 'POST');

    expect(response.status).toBe(502);
    expect(ssh.calls).toHaveLength(2);
    expect(ssh.calls[1].command).toContain("RUSTDESK_MODE='status'");
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: null });
  });

  it('clears the public key after a confirmed removal', async () => {
    const server = await addServer();
    db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(publicKey, server.id);
    const ssh = stubSsh(() => ({ stdout: '---DEMENTIA_RUSTDESK_REMOVED---\n' }));

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`, 'DELETE');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true });
    expect(ssh.calls[0].command).toContain("RUSTDESK_MODE='remove'");
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: null });
  });

  it('removes RustDesk before deleting a node with teardown', async () => {
    const server = await addServer();
    db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(publicKey, server.id);
    const ssh = stubSsh(() => ({ stdout: '---DEMENTIA_RUSTDESK_REMOVED---\n' }));

    const response = await admin.api(`/api/servers/${server.id}?teardown=1`, 'DELETE');

    expect(response.status).toBe(200);
    expect(ssh.calls).toHaveLength(1);
    expect(ssh.calls[0].command).toContain("RUSTDESK_MODE='remove'");
    expect((await admin.api(`/api/servers/${server.id}`)).status).toBe(404);
  });

  it('waits for an in-flight RustDesk install before deleting a node with teardown', async () => {
    const server = await addServer();
    let finishInstall!: (result: { stdout: string }) => void;
    let installStarted!: () => void;
    let deletionLocked!: () => void;
    const installIsStarted = new Promise<void>((resolve) => { installStarted = resolve; });
    const deletionIsLocked = new Promise<void>((resolve) => { deletionLocked = resolve; });
    const acquireDeletion = RustdeskService.acquireNodeDeletion.bind(RustdeskService);
    vi.spyOn(RustdeskService, 'acquireNodeDeletion').mockImplementation((id) => {
      const lock = acquireDeletion(id);
      deletionLocked();
      return lock;
    });
    const ssh = stubSsh((call) => {
      if (call.command.includes("RUSTDESK_MODE='install'")) {
        installStarted();
        return new Promise((resolve) => { finishInstall = resolve; });
      }
      return { stdout: '---DEMENTIA_RUSTDESK_REMOVED---\n' };
    });

    const install = admin.api(`/api/servers/${server.id}/rustdesk`, 'POST');
    await installIsStarted;
    const deletion = admin.api(`/api/servers/${server.id}?teardown=1`, 'DELETE');
    await deletionIsLocked;

    const concurrentInstall = await admin.api(`/api/servers/${server.id}/rustdesk`, 'POST');
    expect(concurrentInstall.status).toBe(409);
    finishInstall({ stdout: `---DEMENTIA_RUSTDESK_OK---\n${publicKey}\n` });

    expect((await install).status).toBe(200);
    expect((await deletion).status).toBe(200);
    expect(ssh.calls.map((call) => call.command.match(/RUSTDESK_MODE='(\w+)'/)?.[1])).toEqual(['install', 'remove']);
    expect((await admin.api(`/api/servers/${server.id}`)).status).toBe(404);
  });

  it('retains the previous public key if a status check cannot connect', async () => {
    const server = await addServer();
    db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(publicKey, server.id);
    stubSsh(() => { throw new Error('SSH unavailable'); });

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`);

    expect(response.status).toBe(502);
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: publicKey });
  });

  it('reports relay_mismatch when hbbs is configured for a previous host and ignores invalid relay_host values', async () => {
    const server = await addServer('new-node.example.com');
    stubSsh(() => ({
      stdout: `---DEMENTIA_RUSTDESK_STATUS---\r\nhbbs=running\r\nhbbr=running\r\npublic_key=${publicKey}\r\nrelay_host=old-node.example.com\r\n---END_DEMENTIA_RUSTDESK_STATUS---\r\n`,
    }));

    const mismatch = await admin.api(`/api/servers/${server.id}/rustdesk`);
    expect(mismatch.status).toBe(200);
    expect(mismatch.body).toMatchObject({
      relay_server: 'new-node.example.com:21117',
      relay_mismatch: true,
      configured_relay_server: 'old-node.example.com:21117',
    });

    stubSsh(() => ({
      stdout: `---DEMENTIA_RUSTDESK_STATUS---\nhbbs=running\nhbbr=running\npublic_key=${publicKey}\nrelay_host=bad host!\n---END_DEMENTIA_RUSTDESK_STATUS---\n`,
    }));
    const invalid = await admin.api(`/api/servers/${server.id}/rustdesk`);
    expect(invalid.status).toBe(200);
    expect(invalid.body.relay_mismatch).toBeUndefined();
    expect(invalid.body.configured_relay_server).toBeUndefined();
  });

  it('sends diagnostic container logs to stderr on startup timeout in deploy-rustdesk.sh', async () => {
    const server = await addServer();
    const ssh = stubSsh(() => ({ stdout: statusOutput() }));

    await admin.api(`/api/servers/${server.id}/rustdesk`);

    expect(ssh.calls[0].input).toContain('docker logs --tail 30 "$HBBS" >&2 || true');
    expect(ssh.calls[0].input).toContain('docker logs --tail 30 "$HBBR" >&2 || true');
  });
});
