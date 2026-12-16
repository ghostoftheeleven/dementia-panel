import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { AuthService } from '../src/services/auth.service.js';
import { loginIpLimiter, loginUserLimiter, reauthLimiter } from '../src/middleware/rate-limit.js';
import { startTestServer } from './test-app.js';

const USER = 'twofa_hardening';
const PASSWORD = 'TestPassword123!';

describe('2FA: перебор и повтор кода, IP сессий', () => {
  let env: Awaited<ReturnType<typeof startTestServer>>;
  let adminId: number;
  let secretBuf: Buffer;

  const login = async (body: Record<string, unknown>) => {
    const res = await env.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD, ...body }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const resetLimiters = () => {
    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) loginIpLimiter.reset(ip);
    loginUserLimiter.reset(USER);
    reauthLimiter.reset(`admin:login:${USER}`);
  };

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    AuthService.resetAdmin(USER, PASSWORD);
    adminId = (db.prepare('SELECT id FROM admins WHERE username = ?').get(USER) as { id: number }).id;
    const { secret } = AuthService.generateTotpSecret(USER);
    secretBuf = AuthService.base32Decode(secret);
    AuthService.enableTotp(adminId, secret, AuthService.generateTotp(secretBuf));
  });

  afterAll(async () => {
    await env.close();
  });

  it('один и тот же TOTP-код второй раз не принимается', () => {
    const step = Math.floor(Date.now() / 1000 / 30);
    const code = AuthService.generateTotp(secretBuf, step);
    expect(AuthService.loginWithTotp(USER, PASSWORD, code)).toHaveProperty('token');
    expect((db.prepare('SELECT totp_last_step FROM admins WHERE id = ?').get(adminId) as { totp_last_step: number }).totp_last_step).toBe(step);
    // Даже если гипотетическое in-memory состояние старой реализации сброшено, запись в БД не позволяет повторить код
    (AuthService as unknown as { lastTotpStep?: { clear?: () => void } }).lastTotpStep?.clear?.();
    expect(AuthService.loginWithTotp(USER, PASSWORD, code)).toBe('invalid_code');
    // предыдущий шаг тоже уже «в прошлом» относительно принятого
    expect(AuthService.loginWithTotp(USER, PASSWORD, AuthService.generateTotp(secretBuf, step - 1))).toBe('invalid_code');
  });

  it('5 неверных кодов блокируют ввод кода даже верным, но не вход без кода', async () => {
    resetLimiters();
    for (let i = 0; i < 5; i++) expect((await login({ totp: '000000' })).status).toBe(401);
    // лимит по IP/логину отдельный: снимаем его, чтобы проверить именно блокировку кода
    loginIpLimiter.reset('127.0.0.1');
    loginUserLimiter.reset(USER);
    const code = AuthService.generateTotp(secretBuf, Math.floor(Date.now() / 1000 / 30) + 1);
    const blocked = await login({ totp: code });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toContain('неверных кодов');
    resetLimiters();
  });

  it('неверный пароль с произвольным кодом не блокирует код администратора', async () => {
    resetLimiters();
    for (let i = 0; i < 5; i++) expect((await login({ password: 'wrong-password', totp: '000000' })).status).toBe(401);
    loginIpLimiter.reset('127.0.0.1');
    loginUserLimiter.reset(USER);
    expect(reauthLimiter.blockedFor(`admin:login:${USER}`)).toBe(0);
    resetLimiters();
  });

  it('сессия после смены пароля сохраняет IP и User-Agent', () => {
    const token = AuthService.changePassword(adminId, PASSWORD, PASSWORD, '203.0.113.9', 'Test Browser');
    expect(token).toBeTruthy();
    const session = db.prepare('SELECT ip, user_agent FROM sessions WHERE admin_id = ? ORDER BY id DESC LIMIT 1').get(adminId) as any;
    expect(session).toEqual({ ip: '203.0.113.9', user_agent: 'Test Browser' });
  });
});

describe('recovery codes: стойкость и обратная совместимость', () => {
  const createAdmin = (username: string): number => {
    const { hash, salt } = AuthService.hashPassword(PASSWORD);
    return Number(db.prepare('INSERT INTO admins (username, password_hash, salt) VALUES (?, ?, ?)').run(username, hash, salt).lastInsertRowid);
  };

  it('новые коды имеют 16 символов и хранятся только как scrypt:<salt>:<hash>', () => {
    const username = `rc_scrypt_${crypto.randomBytes(4).toString('hex')}`;
    const id = createAdmin(username);
    const { secret } = AuthService.generateTotpSecret(username);
    const secretBuf = AuthService.base32Decode(secret);
    const result = AuthService.enableTotp(id, secret, AuthService.generateTotp(secretBuf));
    if (result === 'invalid_code') throw new Error('не удалось включить 2FA для теста');

    expect(result.recoveryCodes).toHaveLength(10);
    for (const code of result.recoveryCodes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
    const row = db.prepare('SELECT recovery_codes FROM admins WHERE id = ?').get(id) as { recovery_codes: string };
    const stored = JSON.parse(row.recovery_codes) as string[];
    expect(stored).toHaveLength(10);
    for (const hash of stored) {
      expect(hash).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
      expect(hash).not.toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('старые SHA-256 хэши принимаются, ввод нормализуется, использованный код удаляется', () => {
    const username = `rc_legacy_${crypto.randomBytes(4).toString('hex')}`;
    const id = createAdmin(username);
    const code = 'ABCDEFGHJKLMNPQR';
    const legacyHash = crypto.createHash('sha256').update(code).digest('hex');
    db.prepare('UPDATE admins SET recovery_codes = ? WHERE id = ?').run(JSON.stringify([legacyHash]), id);

    expect(AuthService.useRecoveryCode(id, 'abcd-efgh jklmnpqr')).toBe(true);
    const row = db.prepare('SELECT recovery_codes FROM admins WHERE id = ?').get(id) as { recovery_codes: string };
    expect(JSON.parse(row.recovery_codes)).toEqual([]);
    expect(AuthService.useRecoveryCode(id, code)).toBe(false);
  });
});
