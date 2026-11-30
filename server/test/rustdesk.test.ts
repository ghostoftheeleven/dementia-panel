import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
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

  it('rejects malformed keys from the remote node without saving them', async () => {
    const server = await addServer();
    stubSsh(() => ({ stdout: '---DEMENTIA_RUSTDESK_OK---\nnot-a-key\n' }));

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`, 'POST');

    expect(response.status).toBe(502);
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

  it('retains the previous public key if a status check cannot connect', async () => {
    const server = await addServer();
    db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(publicKey, server.id);
    stubSsh(() => { throw new Error('SSH unavailable'); });

    const response = await admin.api(`/api/servers/${server.id}/rustdesk`);

    expect(response.status).toBe(502);
    expect(db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(server.id)).toEqual({ rustdesk_public_key: publicKey });
  });
});
