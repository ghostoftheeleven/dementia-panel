import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { getSetting, setSetting } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { HttpError } from '../utils/http.js';
import { shellQuote } from '../utils/net.js';
import { decryptSecret, encryptSecret } from './secrets.service.js';
import { SshService } from './ssh.service.js';
import { ProvisionService } from './provision.service.js';

const ACME_PROD_DIRECTORY_URL = 'https://acme-v02.api.letsencrypt.org/directory';
const ACME_STAGING_DIRECTORY_URL = 'https://acme-staging-v02.api.letsencrypt.org/directory';
const ACME_TIMEOUT_MS = 20_000;
const ACME_POLL_INTERVAL_MS = 2_000;
const ACME_POLL_TIMEOUT_MS = 30_000;
const DNS_PROPAGATION_TIMEOUT_MS = 90_000;
const ACCOUNT_KEY_SETTING = 'acme_dns_account_key';
const CF_ZONE_ID_RE = /^[a-f0-9]{32}$/i;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CloudflareZone {
  id: string;
  name: string;
}

interface CloudflareTxtRecord {
  id?: string;
  content?: string;
}

interface CloudflareErrorItem {
  message?: string;
}

interface CloudflareApiResult<T> {
  success?: boolean;
  result?: T;
  errors?: CloudflareErrorItem[];
}

interface CreatedTxtRecord {
  zoneId: string;
  name: string;
  content: string;
  id: string | null;
}

interface AcmeDirectory {
  newNonce: string;
  newAccount: string;
  newOrder: string;
}

interface RsaJwk {
  e: string;
  kty: string;
  n: string;
}

interface AcmeSession {
  directory: AcmeDirectory;
  keyObject: crypto.KeyObject;
  jwk: RsaJwk;
  thumbprint: string;
  nonce: string | null;
  kid: string | null;
}

interface AcmeProblem {
  type?: string;
  title?: string;
  detail?: string;
}

interface AcmePostResult {
  data: Record<string, unknown> | null;
  text: string;
  headers: Headers;
  status: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function networkReason(error: unknown): string {
  const err = error as { name?: string; cause?: { code?: string }; code?: string; message?: string } | null;
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'истекло время ожидания';
  return err?.cause?.code || err?.code || err?.message || 'сетевая ошибка';
}

function base64Url(input: Buffer | string): string {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sha256Base64Url(input: string): string {
  return base64Url(crypto.createHash('sha256').update(input, 'utf8').digest());
}

function derLength(length: number): Buffer {
  if (!Number.isInteger(length) || length < 0) throw new Error('Некорректная длина DER');
  if (length < 128) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, ...parts: (Buffer | Uint8Array | undefined)[]): Buffer {
  const content = Buffer.concat(parts.filter(Boolean).map((part) => Buffer.isBuffer(part) ? part : Buffer.from(part!)));
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map((part) => Number(part));
  if (parts.length < 2 || parts.some((part) => !Number.isInteger(part) || part < 0)) throw new Error('Некорректный OID');
  const out = [parts[0] * 40 + parts[1]];
  for (const part of parts.slice(2)) {
    if (part === 0) {
      out.push(0);
      continue;
    }
    const encoded: number[] = [];
    for (let value = part; value > 0; value = Math.floor(value / 128)) encoded.unshift(value % 128);
    for (let index = 0; index < encoded.length - 1; index++) encoded[index] |= 0x80;
    out.push(...encoded);
  }
  return der(0x06, Buffer.from(out));
}

function derBitString(payload: Buffer): Buffer {
  return der(0x03, Buffer.concat([Buffer.from([0]), payload]));
}

function pemBlock(type: string, derBytes: Buffer): string {
  const body = derBytes.toString('base64').match(/.{1,64}/g)?.join('\n') || '';
  return `-----BEGIN ${type}-----\n${body}\n-----END ${type}-----\n`;
}

function createCsr(domain: string): { csrDer: Buffer; keyPem: string } {
  const keyPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = keyPair.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const cnValue = Buffer.from(domain, 'utf8');
  const subject = der(0x30, der(0x31, der(0x30, derOid('2.5.4.3'), der(0x0c, cnValue))));
  const sanNames = der(0x30, der(0x82, Buffer.from(domain, 'ascii')));
  const sanExtension = der(0x30, derOid('2.5.29.17'), der(0x04, sanNames));
  const extensions = der(0x30, sanExtension);
  const extensionRequest = der(0x30, derOid('1.2.840.113549.1.9.14'), der(0x31, extensions));
  const attributes = der(0xa0, extensionRequest);
  const requestInfo = der(0x30, der(0x02, Buffer.from([0])), subject, spki, attributes);
  const algorithm = der(0x30, derOid('1.2.840.113549.1.1.11'), der(0x05));
  const signature = crypto.sign('sha256', requestInfo, keyPair.privateKey);
  const csrDer = der(0x30, requestInfo, algorithm, derBitString(signature));
  return {
    csrDer,
    keyPem: keyPair.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
  };
}

function generateRsaPrivateKeyPem(): string {
  return crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
}

function rsaJwkThumbprint(jwk: RsaJwk): string {
  return sha256Base64Url(JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n }));
}

function rsaJwkFromPrivateKey(privateKey: crypto.KeyObject): RsaJwk {
  if (privateKey.asymmetricKeyType !== 'rsa') throw new HttpError(500, 'ACME account key должен быть RSA-ключом');
  const exported = crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as { e?: string; n?: string; kty?: string };
  if (!exported.e || !exported.n || exported.kty !== 'RSA') throw new HttpError(500, 'Не удалось получить публичную часть ACME account key');
  return { e: exported.e, kty: 'RSA', n: exported.n };
}

function cloudflareFailure(status: number, data: CloudflareApiResult<unknown> | null, action: string): HttpError {
  const detail = (Array.isArray(data?.errors) ? data.errors : [])
    .map((item) => item?.message)
    .filter(Boolean)
    .join('; ');
  let message: string;
  if (status === 401) {
    message = 'Токен Cloudflare недействителен. Проверьте API Token с правами Zone:Read и Zone:DNS:Edit';
  } else if (status === 403) {
    message = action === 'dns-write'
      ? 'Токен Cloudflare не имеет права Zone:DNS:Edit для этой зоны'
      : 'Токен Cloudflare не имеет доступа к зонам аккаунта (нужны Zone:Read и Zone:DNS:Edit)';
  } else {
    message = detail ? `Cloudflare API: ${detail}` : `Cloudflare API вернул ошибку HTTP ${status || 'без кода'}`;
  }
  return new HttpError(status === 401 || status === 403 ? 400 : 502, message);
}

async function cloudflareApi<T>(token: string, path: string, options: { method?: string; body?: unknown; action?: string } = {}): Promise<T | null> {
  const { method = 'GET', body, action = 'read' } = options;
  let response: Response;
  try {
    response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ACME_TIMEOUT_MS),
    });
  } catch (error) {
    throw new HttpError(502, `Не удалось связаться с Cloudflare API: ${networkReason(error)}`);
  }
  const text = await response.text().catch(() => '');
  let data: CloudflareApiResult<T> | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as CloudflareApiResult<T>;
    } catch {
      data = null;
    }
  }
  if (!response.ok || data?.success === false) throw cloudflareFailure(response.status, data, action);
  return data?.result ?? null;
}

async function listCloudflareZones(token: string): Promise<CloudflareZone[]> {
  const result = await cloudflareApi<CloudflareZone[]>(token, '/zones?per_page=100', { action: 'zone-read' });
  return Array.isArray(result) ? result : [];
}

function findCloudflareZone(zones: CloudflareZone[], domain: string): CloudflareZone | null {
  const cleanDomain = domain.toLowerCase();
  return (zones || [])
    .map((zone) => ({ id: zone.id, name: String(zone.name || '').toLowerCase() }))
    .filter((zone) => zone.id && zone.name && (cleanDomain === zone.name || cleanDomain.endsWith(`.${zone.name}`)))
    .sort((a, b) => b.name.length - a.name.length)[0] || null;
}

async function createCloudflareTxt(token: string, zoneId: string, name: string, content: string): Promise<CloudflareTxtRecord | null> {
  return cloudflareApi<CloudflareTxtRecord>(token, `/zones/${zoneId}/dns_records`, {
    method: 'POST',
    action: 'dns-write',
    body: { type: 'TXT', name, content, ttl: 120 },
  });
}

async function listCloudflareTxt(token: string, zoneId: string, name: string): Promise<CloudflareTxtRecord[]> {
  const result = await cloudflareApi<CloudflareTxtRecord[]>(token, `/zones/${zoneId}/dns_records?type=TXT&name=${encodeURIComponent(name)}`, { action: 'zone-read' });
  return Array.isArray(result) ? result : [];
}

async function deleteCloudflareTxt(token: string, zoneId: string, recordId: string): Promise<void> {
  await cloudflareApi(token, `/zones/${zoneId}/dns_records/${recordId}`, { method: 'DELETE', action: 'dns-write' });
}

async function cleanupCloudflareTxt(token: string, record: CreatedTxtRecord): Promise<void> {
  const ids = new Set(record.id ? [record.id] : []);
  if (!record.id) {
    try {
      for (const item of await listCloudflareTxt(token, record.zoneId, record.name)) {
        if (item?.id && item?.content === record.content) ids.add(item.id);
      }
    } catch {
      // best-effort очистка после оборвавшегося создания записи
    }
  }
  for (const id of ids) {
    try {
      await deleteCloudflareTxt(token, record.zoneId, id);
    } catch {
      // TXT-запись TTL 120 останется без влияния на сервис; выпуск уже завершился ошибкой/успехом
    }
  }
}

async function authoritativeDnsServers(zoneName: string): Promise<string[]> {
  const names = await dns.resolveNs(zoneName).catch(() => [] as string[]);
  const servers: string[] = [];
  for (const name of names) {
    const v4 = await dns.resolve4(name).catch(() => [] as string[]);
    servers.push(...v4.slice(0, 2));
  }
  if (servers.length === 0) {
    for (const name of names) {
      const v6 = await dns.resolve6(name).catch(() => [] as string[]);
      servers.push(...v6.slice(0, 1));
    }
  }
  return [...new Set(servers)].slice(0, 6);
}

async function waitForTxtRecord(name: string, expected: string, zoneName: string, timeoutMs = DNS_PROPAGATION_TIMEOUT_MS): Promise<void> {
  const servers = await authoritativeDnsServers(zoneName);
  if (servers.length === 0) {
    throw new HttpError(502, `Не удалось определить авторитетные DNS-сервера зоны ${zoneName}`);
  }
  const resolver = new dns.Resolver();
  resolver.setServers(servers);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const rows = await resolver.resolveTxt(name);
      const values = rows.map((chunks) => chunks.join(''));
      if (values.includes(expected)) return;
    } catch {
      // DNS propagation retry
    }
    await sleep(2_000);
  }
  throw new HttpError(502, `TXT-запись ${name} не появилась на авторитетных DNS-серверах зоны ${zoneName} за 90 секунд`);
}

async function acmeDirectory(staging: boolean): Promise<AcmeDirectory> {
  const url = staging ? ACME_STAGING_DIRECTORY_URL : ACME_PROD_DIRECTORY_URL;
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(ACME_TIMEOUT_MS) });
  } catch (error) {
    throw new HttpError(502, `Не удалось связаться с Let's Encrypt: ${networkReason(error)}`);
  }
  if (!response.ok) throw new HttpError(502, `Let's Encrypt вернул ошибку каталога ACME (HTTP ${response.status})`);
  const data = await response.json().catch(() => null) as Partial<AcmeDirectory> | null;
  if (!data?.newNonce || !data?.newAccount || !data?.newOrder) {
    throw new HttpError(502, "Let's Encrypt вернул некорректный каталог ACME");
  }
  return { newNonce: data.newNonce, newAccount: data.newAccount, newOrder: data.newOrder };
}

async function acmeFetchNonce(session: AcmeSession): Promise<string> {
  let response: Response;
  try {
    response = await fetch(session.directory.newNonce, { method: 'HEAD', signal: AbortSignal.timeout(ACME_TIMEOUT_MS) });
  } catch (error) {
    throw new HttpError(502, `Не удалось получить nonce Let's Encrypt: ${networkReason(error)}`);
  }
  const nonce = response.headers.get('replay-nonce');
  if (!response.ok || !nonce) throw new HttpError(502, `Let's Encrypt не вернул nonce (HTTP ${response.status})`);
  return nonce;
}

function acmeProblemError(problem: AcmeProblem | null, status: number, prefix: string): HttpError {
  const detail = problem?.detail || problem?.title || '';
  const type = typeof problem?.type === 'string' ? problem.type.split(':').pop() : '';
  const suffix = detail ? `: ${detail}` : type ? `: ${type}` : ` (HTTP ${status})`;
  return new HttpError(502, `${prefix}${suffix}`);
}

function signJws(session: AcmeSession, url: string, payload: unknown, useJwk: boolean): string {
  const protectedHeader = {
    alg: 'RS256',
    nonce: session.nonce,
    url,
    ...(useJwk ? { jwk: session.jwk } : { kid: session.kid }),
  };
  const protectedB64 = base64Url(JSON.stringify(protectedHeader));
  const payloadB64 = payload === '' ? '' : base64Url(JSON.stringify(payload));
  const signature = crypto.sign('sha256', Buffer.from(`${protectedB64}.${payloadB64}`, 'utf8'), session.keyObject);
  return JSON.stringify({ protected: protectedB64, payload: payloadB64, signature: base64Url(signature) });
}

async function acmePost(session: AcmeSession, url: string, payload: unknown, options: { useJwk?: boolean } = {}): Promise<AcmePostResult> {
  const { useJwk = false } = options;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!session.nonce) session.nonce = await acmeFetchNonce(session);
    let response: Response;
    let text = '';
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/jose+json' },
        body: signJws(session, url, payload, useJwk),
        signal: AbortSignal.timeout(ACME_TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      throw new HttpError(502, `Не удалось связаться с Let's Encrypt: ${networkReason(error)}`);
    }
    const nextNonce = response.headers.get('replay-nonce');
    if (nextNonce) session.nonce = nextNonce;
    let data: Record<string, unknown> | null = null;
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = null;
      }
    }
    if (response.ok) return { data, text, headers: response.headers, status: response.status };
    if (typeof data?.type === 'string' && data.type.endsWith('badNonce') && attempt < 2) {
      session.nonce = null;
      continue;
    }
    throw acmeProblemError(data as AcmeProblem | null, response.status, "Let's Encrypt отклонил запрос");
  }
  throw new HttpError(502, "Let's Encrypt несколько раз отклонил nonce ACME");
}

async function createAcmeSession(accountKeyPem: string, email: string | undefined, staging: boolean): Promise<AcmeSession> {
  const directory = await acmeDirectory(staging);
  const keyObject = crypto.createPrivateKey(accountKeyPem);
  const jwk = rsaJwkFromPrivateKey(keyObject);
  const session: AcmeSession = {
    directory,
    keyObject,
    jwk,
    thumbprint: rsaJwkThumbprint(jwk),
    nonce: null,
    kid: null,
  };
  session.nonce = await acmeFetchNonce(session);
  const payload: Record<string, unknown> = { termsOfServiceAgreed: true };
  if (email) payload.contact = [`mailto:${email}`];
  const account = await acmePost(session, directory.newAccount, payload, { useJwk: true });
  session.kid = account.headers.get('location');
  if (!session.kid) throw new HttpError(502, "Let's Encrypt не вернул адрес ACME-аккаунта");
  return session;
}

function challengeArray(authz: Record<string, unknown> | null): Record<string, unknown>[] {
  return Array.isArray(authz?.challenges) ? authz.challenges as Record<string, unknown>[] : [];
}

function authorizationFailure(authz: Record<string, unknown> | null): HttpError {
  const challenges = challengeArray(authz);
  const challenge = challenges.find((item) => item?.type === 'dns-01' && item?.error)
    || challenges.find((item) => item?.error)
    || challenges.find((item) => item?.type === 'dns-01');
  const error = challenge?.error as { detail?: string } | undefined;
  const detail = error?.detail || (authz?.error as { detail?: string } | undefined)?.detail || '';
  const identifier = authz?.identifier as { value?: string } | undefined;
  const domain = identifier?.value || 'домен';
  return new HttpError(400, `Домен ${domain} не прошёл проверку Let's Encrypt по DNS-01${detail ? `: ${detail}` : ''}`);
}

async function pollAuthorization(session: AcmeSession, url: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + ACME_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { data: authz } = await acmePost(session, url, '');
    if (authz?.status === 'valid') return authz;
    if (authz?.status === 'invalid' || authz?.status === 'expired' || authz?.status === 'deactivated') throw authorizationFailure(authz);
    await sleep(ACME_POLL_INTERVAL_MS);
  }
  throw new HttpError(502, "Let's Encrypt не завершил проверку DNS-01 за 30 секунд");
}

function challengeRecordName(identifierValue: string): string {
  return `_acme-challenge.${identifierValue.replace(/^\*\./, '').toLowerCase()}`;
}

async function completeDnsAuthorization(
  session: AcmeSession,
  authzUrl: string,
  cfToken: string,
  zone: CloudflareZone,
  createdRecords: CreatedTxtRecord[],
): Promise<void> {
  const { data: initial } = await acmePost(session, authzUrl, '');
  if (initial?.status === 'valid') return;
  if (initial?.status !== 'pending') throw authorizationFailure(initial);
  const challenge = challengeArray(initial).find((item) => item?.type === 'dns-01');
  if (!challenge?.url || !challenge?.token) throw new HttpError(502, "Let's Encrypt не предложил проверку DNS-01 для домена");
  if (challenge.status === 'valid') {
    await pollAuthorization(session, authzUrl);
    return;
  }
  const keyAuthorization = `${challenge.token}.${session.thumbprint}`;
  const txtValue = sha256Base64Url(keyAuthorization);
  const identifier = initial.identifier as { value?: string } | undefined;
  if (!identifier?.value) throw new HttpError(502, "Let's Encrypt вернул авторизацию без домена");
  const recordName = challengeRecordName(identifier.value);
  const record: CreatedTxtRecord = { zoneId: zone.id, name: recordName, content: txtValue, id: null };
  createdRecords.push(record);
  const created = await createCloudflareTxt(cfToken, zone.id, recordName, txtValue);
  record.id = created?.id || null;
  await waitForTxtRecord(recordName, txtValue, zone.name);
  await acmePost(session, String(challenge.url), {});
  await pollAuthorization(session, authzUrl);
}

async function pollOrder(session: AcmeSession, url: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + ACME_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { data: order } = await acmePost(session, url, '');
    if (order?.status === 'valid') return order;
    if (order?.status === 'invalid') {
      const error = order.error as { detail?: string } | undefined;
      throw new HttpError(400, `Let's Encrypt отклонил заказ сертификата${error?.detail ? `: ${error.detail}` : ''}`);
    }
    await sleep(ACME_POLL_INTERVAL_MS);
  }
  throw new HttpError(502, "Let's Encrypt не выпустил сертификат за 30 секунд после финализации");
}

function normalizeAcmeDomain(raw: string): string {
  const domain = raw.trim().toLowerCase().replace(/\.$/, '');
  const wildcard = domain.startsWith('*.');
  const base = wildcard ? domain.slice(2) : domain;
  if (domain.length > 253 || !DOMAIN_RE.test(base)) {
    throw new HttpError(400, 'Укажите корректное доменное имя для сертификата');
  }
  return wildcard ? `*.${base}` : base;
}

function normalizeAcmeEmail(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const email = raw.trim();
  if (!email) return undefined;
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'Укажите корректный email для ACME');
  return email;
}

function certificateExpiryDate(certPem: string): Date {
  try {
    const cert = new crypto.X509Certificate(certPem);
    const date = new Date(cert.validTo);
    if (Number.isNaN(date.getTime())) throw new Error('bad date');
    return date;
  } catch {
    throw new HttpError(400, 'Некорректный PEM-сертификат');
  }
}

async function obtainDns01Certificate(options: {
  domain: string;
  email?: string;
  cfToken: string;
  zone: CloudflareZone;
  accountKeyPem: string;
  staging: boolean;
}): Promise<{ certPem: string; keyPem: string; expiresAt: string }> {
  const { domain, email, cfToken, zone, accountKeyPem, staging } = options;
  const session = await createAcmeSession(accountKeyPem, email, staging);
  const orderResponse = await acmePost(session, session.directory.newOrder, {
    identifiers: [{ type: 'dns', value: domain }],
  });
  const order = orderResponse.data;
  const orderUrl = orderResponse.headers.get('location');
  if (!orderUrl || !order?.finalize || !Array.isArray(order.authorizations)) {
    throw new HttpError(502, "Let's Encrypt вернул некорректный заказ сертификата");
  }
  const createdRecords: CreatedTxtRecord[] = [];
  try {
    for (const authzUrl of order.authorizations) {
      if (typeof authzUrl !== 'string') throw new HttpError(502, "Let's Encrypt вернул некорректную авторизацию домена");
      await completeDnsAuthorization(session, authzUrl, cfToken, zone, createdRecords);
    }
    const csr = createCsr(domain);
    await acmePost(session, String(order.finalize), { csr: base64Url(csr.csrDer) });
    const finalOrder = await pollOrder(session, orderUrl);
    if (typeof finalOrder?.certificate !== 'string') throw new HttpError(502, "Let's Encrypt не вернул ссылку на сертификат");
    const certificate = await acmePost(session, finalOrder.certificate, '');
    if (!certificate.text.includes('-----BEGIN CERTIFICATE-----')) {
      throw new HttpError(502, "Let's Encrypt вернул некорректную цепочку сертификата");
    }
    return {
      certPem: certificate.text,
      keyPem: csr.keyPem,
      expiresAt: certificateExpiryDate(certificate.text).toISOString(),
    };
  } finally {
    for (const record of [...createdRecords].reverse()) {
      await cleanupCloudflareTxt(cfToken, record);
    }
  }
}

export interface IssueDns01CertOptions {
  domain: string;
  cfToken?: string;
  email?: string;
  staging?: boolean;
}

/**
 * Общий ACME v2 DNS-01/Cloudflare сервис панели и runtime-плагинов.
 * Реализация использует только node:crypto/fetch/node:dns: независимый account key хранится
 * в settings зашифрованным, поэтому автоматически входит в резервную копию БД вместе с secret.key.
 */
export class AcmeDnsService {
  private static issueQueue: Promise<unknown> = Promise.resolve();

  /** Формат Cloudflare API Token: отсекает Global API Key (37 hex) и R2 Secret (64 hex), но не обращается в сеть */
  static validateCloudflareToken(token: string): boolean {
    if (typeof token !== 'string') return false;
    const clean = token.trim();
    if (clean.length < 20 || clean.length > 128 || clean !== token.trim()) return false;
    if (!/^[A-Za-z0-9_-]+$/.test(clean)) return false;
    if (/^[a-f0-9]{37}$/i.test(clean)) return false;
    if (/^[a-f0-9]{64}$/i.test(clean)) return false;
    return true;
  }

  /** Сохранённый токен панели. Основной исторический ключ — cf_token; cloudflare_api_token поддержан как явный SDK-ключ и имеет приоритет. */
  static getPanelCloudflareToken(): string | null {
    for (const key of ['cloudflare_api_token', 'cf_token']) {
      try {
        const token = decryptSecret(getSetting(key));
        if (token) return token;
      } catch {
        // повреждённое значение не должно ломать плагины: считаем, что токена нет
      }
    }
    return null;
  }

  private static accountKeyPem(): string {
    try {
      const existing = decryptSecret(getSetting(ACCOUNT_KEY_SETTING));
      if (existing) {
        const key = crypto.createPrivateKey(existing);
        if (key.asymmetricKeyType === 'rsa') return existing;
      }
    } catch {
      // повреждённый account key заменяется новым: ACME account не хранит важных данных панели
    }
    const created = generateRsaPrivateKeyPem();
    setSetting(ACCOUNT_KEY_SETTING, encryptSecret(created));
    return created;
  }

  private static exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.issueQueue;
    const next = previous.catch(() => {}).then(fn);
    this.issueQueue = next.catch(() => {});
    return next;
  }

  /** Выпуск сертификата Let's Encrypt через DNS-01 в Cloudflare. Созданные TXT-записи удаляются в finally даже при ошибке. */
  static issueDns01Cert(options: IssueDns01CertOptions): Promise<{ certPem: string; keyPem: string; expiresAt: string }> {
    return this.exclusive(async () => {
      if (!options || typeof options !== 'object') throw new HttpError(400, 'Некорректные параметры выпуска сертификата');
      const domain = normalizeAcmeDomain(String(options.domain ?? ''));
      const email = normalizeAcmeEmail(options.email);
      const token = (options.cfToken ?? this.getPanelCloudflareToken() ?? '').trim();
      if (!token) throw new HttpError(400, 'Не сохранён токен Cloudflare. Настройте домен панели или передайте cfToken.');
      if (!this.validateCloudflareToken(token)) {
        throw new HttpError(400, 'Укажите Cloudflare API Token, а не Global API Key или R2 Secret');
      }
      const zoneLookupName = domain.replace(/^\*\./, '');
      const zones = await listCloudflareZones(token);
      const zone = findCloudflareZone(zones, zoneLookupName);
      if (!zone || !CF_ZONE_ID_RE.test(zone.id)) {
        throw new HttpError(400, 'DNS-зона домена не найдена. Нужны права Zone:Read и DNS:Edit на эту зону.');
      }
      return obtainDns01Certificate({
        domain,
        email,
        cfToken: token,
        zone,
        accountKeyPem: this.accountKeyPem(),
        staging: options.staging === true,
      });
    });
  }

  /** Срок действия PEM-сертификата в ISO и целых оставшихся днях (округление вверх; для истёкшего — отрицательное/нулевое значение) */
  static checkCertExpiry(certPem: string): { validTo: string; daysRemaining: number } {
    if (typeof certPem !== 'string' || !certPem.includes('-----BEGIN CERTIFICATE-----')) {
      throw new HttpError(400, 'Некорректный PEM-сертификат');
    }
    const date = certificateExpiryDate(certPem);
    return { validTo: date.toISOString(), daysRemaining: Math.ceil((date.getTime() - Date.now()) / 86_400_000) };
  }

  /** Безопасная доставка fullchain/privkey на ноду по SSH через stdin; ключ получает права 600, старые файлы не затираются при ошибке распаковки. */
  static async deployCertToNode(
    server: Pick<ServerRow, 'id' | 'host' | 'ssh_port' | 'ssh_user' | 'ssh_password' | 'ssh_key' | 'host_key'>,
    remoteDir: string,
    certPem: string,
    keyPem: string,
  ): Promise<void> {
    if (typeof remoteDir !== 'string' || !remoteDir.startsWith('/') || remoteDir.length > 180 || /[\r\n\0]/.test(remoteDir)) {
      throw new HttpError(400, 'Некорректный удалённый каталог для сертификата');
    }
    if (!certPem.includes('-----BEGIN CERTIFICATE-----') || !/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(keyPem)) {
      throw new HttpError(400, 'Некорректные PEM сертификата или приватного ключа');
    }
    const qdir = shellQuote(remoteDir);
    const script = [
      'umask 077',
      `mkdir -p ${qdir}`,
      `tmp=${qdir}/.cert-upload.$$`,
      `cert_tmp=${qdir}/.fullchain.pem.$$`,
      `key_tmp=${qdir}/.privkey.pem.$$`,
      `cat > "$tmp" && sed -n '1p' "$tmp" | base64 -d > "$cert_tmp" && sed -n '2p' "$tmp" | base64 -d > "$key_tmp" && chmod 600 "$cert_tmp" "$key_tmp" && mv -f "$cert_tmp" ${qdir}/fullchain.pem && mv -f "$key_tmp" ${qdir}/privkey.pem`,
      'rc=$?',
      'rm -f "$tmp" "$cert_tmp" "$key_tmp"',
      'exit $rc',
    ].join('\n');
    const input = `${Buffer.from(`${certPem.trim()}\n`, 'utf8').toString('base64')}\n${Buffer.from(`${keyPem.trim()}\n`, 'utf8').toString('base64')}\n`;
    const credentials = ProvisionService.getCredentials(server);
    const sudo = SshService.sudo(credentials);
    const result = await SshService.executeCommand(credentials, `${sudo}sh -c ${shellQuote(script)}`, { input, timeoutMs: 30_000 });
    if (result.code !== 0) {
      const detail = result.stderr.trim() || `код ${result.code}`;
      throw new HttpError(502, `Не удалось установить сертификат на ноду: ${detail}`);
    }
  }
}
