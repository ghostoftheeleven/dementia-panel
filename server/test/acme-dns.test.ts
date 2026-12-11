import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generate } from 'selfsigned';
import { db, initDatabase, setSetting } from '../src/db/index.js';
import { AcmeDnsService } from '../src/services/acme-dns.service.js';
import { encryptSecret } from '../src/services/secrets.service.js';
import { getServer, insertServer } from './helpers/db.js';
import { stubSsh } from './helpers/ssh-stub.js';

beforeAll(() => {
  initDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
  db.prepare("DELETE FROM settings WHERE key IN ('cf_token', 'cloudflare_api_token')").run();
});

describe('AcmeDnsService: Cloudflare token и срок сертификата', () => {
  it('принимает API Token, но отклоняет Global API Key и R2 Secret по формату', () => {
    expect(AcmeDnsService.validateCloudflareToken('cf_api_token_abcdef-1234567890')).toBe(true);
    expect(AcmeDnsService.validateCloudflareToken('a'.repeat(37))).toBe(false);
    expect(AcmeDnsService.validateCloudflareToken('b'.repeat(64))).toBe(false);
    expect(AcmeDnsService.validateCloudflareToken('short')).toBe(false);
    expect(AcmeDnsService.validateCloudflareToken('token with spaces')).toBe(false);
  });

  it('читает сохранённый cf_token панели и поддерживает явный cloudflare_api_token как приоритетный SDK-ключ', () => {
    expect(AcmeDnsService.getPanelCloudflareToken()).toBeNull();
    setSetting('cf_token', encryptSecret('panel-cf-token')!);
    expect(AcmeDnsService.getPanelCloudflareToken()).toBe('panel-cf-token');
    setSetting('cloudflare_api_token', encryptSecret('sdk-cf-token')!);
    expect(AcmeDnsService.getPanelCloudflareToken()).toBe('sdk-cf-token');
  });

  it('checkCertExpiry возвращает validTo и оставшиеся дни, а битый PEM отклоняет', async () => {
    const notAfterDate = new Date(Date.now() + 10 * 86_400_000);
    const pems = await generate([{ name: 'commonName', value: 'acme.example.com' }], {
      keySize: 2048,
      algorithm: 'sha256',
      notBeforeDate: new Date(Date.now() - 60_000),
      notAfterDate,
    });
    const expiry = AcmeDnsService.checkCertExpiry(pems.cert);
    expect(expiry.validTo).toBe(new Date(notAfterDate.getTime()).toISOString().replace(/\.\d{3}Z$/, '.000Z'));
    expect(expiry.daysRemaining).toBeGreaterThanOrEqual(9);
    expect(expiry.daysRemaining).toBeLessThanOrEqual(10);
    expect(() => AcmeDnsService.checkCertExpiry('not pem')).toThrow('PEM');
  }, 30000);
});

describe('AcmeDnsService.deployCertToNode', () => {
  it('передаёт cert/key через stdin и устанавливает оба файла с chmod 600 одной безопасной командой', async () => {
    const serverId = insertServer({ name: 'acme-node', host: '198.51.100.120' });
    const server = getServer(serverId);
    const ssh = stubSsh(() => ({ stdout: 'ok\n' }));
    const certPem = '-----BEGIN CERTIFICATE-----\nMIIBtest\n-----END CERTIFICATE-----\n';
    const keyPem = '-----BEGIN PRIVATE KEY-----\nMIIEtest\n-----END PRIVATE KEY-----\n';

    await AcmeDnsService.deployCertToNode(server, '/opt/plugin/certs', certPem, keyPem);

    expect(ssh.calls).toHaveLength(1);
    const call = ssh.calls[0];
    expect(call.host).toBe('198.51.100.120');
    expect(call.command).toContain('chmod 600');
    expect(call.command).toContain('fullchain.pem');
    expect(call.command).toContain('privkey.pem');
    const [cert64, key64] = (call.input ?? '').trim().split('\n');
    expect(Buffer.from(cert64, 'base64').toString('utf8')).toBe(certPem);
    expect(Buffer.from(key64, 'base64').toString('utf8')).toBe(keyPem);
  });

  it('отклоняет относительный remoteDir и несоответствующие PEM до SSH', async () => {
    const serverId = insertServer({ name: 'acme-node-invalid', host: '198.51.100.121' });
    const ssh = stubSsh();
    await expect(AcmeDnsService.deployCertToNode(getServer(serverId), 'relative/path', 'x', 'y')).rejects.toThrow('удалённый каталог');
    await expect(AcmeDnsService.deployCertToNode(getServer(serverId), '/opt/certs', 'x', 'y')).rejects.toThrow('PEM');
    expect(ssh.calls).toHaveLength(0);
  });
});
