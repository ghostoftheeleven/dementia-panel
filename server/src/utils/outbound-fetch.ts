import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import { HttpError } from './http.js';

export interface OutboundHostCheckOptions {
  allowLoopback?: boolean;
  allowPrivate?: boolean;
}

function parseIpv4Parts(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const result: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) return null;
    const value = Number(part);
    if (value > 255) return null;
    result.push(value);
  }
  return result;
}

function parseIpv6Side(side: string): number[] | null {
  if (!side) return [];
  const tokens = side.split(':');
  if (tokens.some((token) => token.length === 0)) return null;
  const result: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.includes('.')) {
      if (i !== tokens.length - 1) return null;
      const ipv4 = parseIpv4Parts(token);
      if (!ipv4) return null;
      result.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
    } else {
      if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
      result.push(parseInt(token, 16));
    }
  }
  return result;
}

function parseIpv6Parts(ip: string): number[] | null {
  const sides = ip.split('::');
  if (sides.length > 2) return null;
  if (sides.length === 1) {
    const parts = parseIpv6Side(sides[0]);
    return parts && parts.length === 8 ? parts : null;
  }
  const left = parseIpv6Side(sides[0]);
  const right = parseIpv6Side(sides[1]);
  if (!left || !right) return null;
  const compressed = 8 - left.length - right.length;
  if (compressed < 1) return null;
  return [...left, ...Array<number>(compressed).fill(0), ...right];
}

function mappedIpv4(parts: number[]): number[] | null {
  if (parts.length !== 8) return null;
  for (let i = 0; i < 5; i++) if (parts[i] !== 0) return null;
  if (parts[5] !== 0xffff) return null;
  return [parts[6] >> 8, parts[6] & 0xff, parts[7] >> 8, parts[7] & 0xff];
}

/**
 * IPv4, встроенный в IPv6-адрес: IPv4-compatible `::a.b.c.d`, NAT64 `64:ff9b::/96` и 6to4 `2002::/16`.
 * На таких сетях `64:ff9b::a9fe:a9fe` действительно означает 169.254.169.254, поэтому адрес нельзя считать «обычным IPv6».
 */
function embeddedIpv4(parts: number[]): number[] | null {
  if (parts.length !== 8) return null;
  const fromTail = () => [parts[6] >> 8, parts[6] & 0xff, parts[7] >> 8, parts[7] & 0xff];
  if (parts.slice(0, 6).every((part) => part === 0) && (parts[6] || parts[7])) return fromTail();
  if (parts[0] === 0x0064 && parts[1] === 0xff9b && parts.slice(2, 6).every((part) => part === 0)) return fromTail();
  if (parts[0] === 0x2002) return [parts[1] >> 8, parts[1] & 0xff, parts[2] >> 8, parts[2] & 0xff];
  return null;
}

function ipv4Network(parts: number[], first: number, second?: number, third?: number): boolean {
  if (parts[0] !== first) return false;
  if (second !== undefined && parts[1] !== second) return false;
  if (third !== undefined && parts[2] !== third) return false;
  return true;
}

function isPrivateIpv4(parts: number[]): boolean {
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    ipv4Network(parts, 169, 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    ipv4Network(parts, 192, 0, 0) ||
    ipv4Network(parts, 192, 0, 2) ||
    ipv4Network(parts, 192, 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    ipv4Network(parts, 198, 51, 100) ||
    ipv4Network(parts, 203, 0, 113) ||
    (a >= 224 && a <= 239) ||
    a >= 240
  );
}

function normalizeIp(ip: string): { ipv4: number[] | null; ipv6: number[] | null } {
  let clean = ip.trim();
  if (clean.startsWith('[') && clean.endsWith(']')) clean = clean.slice(1, -1);
  if (net.isIPv4(clean)) return { ipv4: parseIpv4Parts(clean), ipv6: null };
  if (net.isIPv6(clean)) return { ipv4: null, ipv6: parseIpv6Parts(clean) };
  return { ipv4: null, ipv6: null };
}

export function isLoopbackIp(ip: string): boolean {
  const parsed = normalizeIp(ip);
  if (parsed.ipv4) return parsed.ipv4[0] === 127;
  if (!parsed.ipv6) return false;
  const mapped = mappedIpv4(parsed.ipv6);
  if (mapped) return mapped[0] === 127;
  const embedded = embeddedIpv4(parsed.ipv6);
  if (embedded && embedded[0] === 127) return true;
  return parsed.ipv6.every((part, index) => part === (index === 7 ? 1 : 0));
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const parsed = normalizeIp(ip);
  if (parsed.ipv4) return isPrivateIpv4(parsed.ipv4);
  if (!parsed.ipv6) return false;
  const mapped = mappedIpv4(parsed.ipv6);
  if (mapped) return isPrivateIpv4(mapped);
  const embedded = embeddedIpv4(parsed.ipv6);
  if (embedded && isPrivateIpv4(embedded)) return true;
  const first = parsed.ipv6[0];
  return (
    parsed.ipv6.every((part) => part === 0) ||
    isLoopbackIp(ip) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xff00) === 0xff00
  );
}

function assertIpAllowed(ip: string, options: OutboundHostCheckOptions): void {
  const loopback = isLoopbackIp(ip);
  if (loopback && !options.allowLoopback) {
    throw new HttpError(400, 'Адрес loopback запрещён для внешнего запроса');
  }
  if (!loopback && isPrivateOrReservedIp(ip) && !options.allowPrivate) {
    throw new HttpError(400, 'Частный или зарезервированный адрес запрещён для внешнего запроса');
  }
}

export async function assertSafeOutboundHost(hostname: string, options: OutboundHostCheckOptions = {}): Promise<string[]> {
  let host = hostname.trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) throw new HttpError(400, 'Пустое имя хоста внешнего запроса');

  if (net.isIP(host)) {
    assertIpAllowed(host, options);
    return [host];
  }

  const normalized = host.replace(/\.$/, '').toLowerCase();
  if (normalized === 'metadata.google.internal' || normalized === 'metadata.goog') {
    throw new HttpError(400, 'Адрес метаданных облачного провайдера запрещён');
  }
  const isLocalhost = normalized === 'localhost' || normalized.endsWith('.localhost');
  if (isLocalhost && !options.allowLoopback) {
    throw new HttpError(400, 'Имя localhost запрещено для внешнего запроса');
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new HttpError(400, `Не удалось определить IP-адрес хоста ${host}`);
  }
  if (addresses.length === 0) throw new HttpError(400, `DNS не вернул адреса для хоста ${host}`);
  const ips = addresses.map((entry) => entry.address);
  for (const ip of ips) assertIpAllowed(ip, options);
  return ips;
}


export interface OutboundFetchOptions extends OutboundHostCheckOptions {
  allowHttp?: boolean;
}

function validateOutboundUrl(
  rawUrl: string,
  options: OutboundFetchOptions,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HttpError(400, 'Некорректный URL внешнего запроса');
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, 'URL внешнего запроса не должен содержать логин или пароль');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && options.allowHttp)) {
    throw new HttpError(400, 'Разрешён только HTTPS URL внешнего запроса');
  }
  return parsed;
}

function headersInitToNode(input: RequestInit['headers']): Record<string, string> {
  const result: Record<string, string> = {};
  if (!input) return result;
  const add = (key: string, value: string) => {
    const existingKey = Object.keys(result).find((k) => k.toLowerCase() === key.toLowerCase());
    if (existingKey) result[existingKey] = `${result[existingKey]}, ${value}`;
    else result[key] = value;
  };
  if (input instanceof Headers) {
    input.forEach((value, key) => add(key, value));
  } else if (Array.isArray(input)) {
    for (const [key, value] of input) add(key, value);
  } else {
    for (const [key, value] of Object.entries(input)) {
      if (Array.isArray(value)) for (const item of value) add(key, String(item));
      else if (value !== undefined) add(key, String(value));
    }
  }
  return result;
}

async function bodyToBuffer(body: RequestInit['body']): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  if (typeof Blob !== 'undefined' && body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (typeof body === 'object' && typeof (body as ReadableStream).getReader === 'function') {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    const chunks: Buffer[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }
  throw new TypeError('Неподдерживаемый тип тела внешнего запроса');
}

function abortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function pinnedLookupFor(ips: string[]) {
  return (hostname: string, options: { family?: number; all?: boolean }, callback: (err: NodeJS.ErrnoException | null, address?: string | Array<{ address: string; family: number }>, family?: number) => void) => {
    const entries = ips
      .map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }))
      .filter((entry) => !options.family || options.family === 0 || entry.family === options.family);
    if (entries.length === 0) {
      const err = new Error(`No pinned address for ${hostname}`) as NodeJS.ErrnoException;
      err.code = 'ENOTFOUND';
      callback(err);
      return;
    }
    if (options.all) {
      callback(null, entries);
      return;
    }
    callback(null, entries[0].address, entries[0].family);
  };
}

async function requestPinned(
  parsed: URL,
  ips: string[],
  init: RequestInit,
  body: Buffer | undefined,
): Promise<Response> {
  const isHttps = parsed.protocol === 'https:';
  const connectHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const headers = headersInitToNode(init.headers);
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'host')) headers.host = parsed.host;
  if (body && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-length')) {
    headers['content-length'] = String(body.byteLength);
  }

  const requestOptions: https.RequestOptions = {
    protocol: parsed.protocol,
    hostname: connectHost,
    port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
    path: `${parsed.pathname}${parsed.search}`,
    method: init.method ?? 'GET',
    headers,
    lookup: pinnedLookupFor(ips) as unknown as https.RequestOptions['lookup'],
    servername: isHttps && !net.isIP(connectHost) ? connectHost : undefined,
  };

  return await new Promise<Response>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      init.signal?.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => req.destroy(abortError());
    const transport = isHttps ? https : http;
    const req = transport.request(requestOptions, (res) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
        else if (value !== undefined) responseHeaders.append(key, String(value));
      }
      res.once('close', () => init.signal?.removeEventListener('abort', onAbort));
      const status = res.statusCode ?? 0;
      const webBody = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
      let response: Response;
      try {
        const bodiless = status === 204 || status === 304;
        response = new Response(bodiless ? null : webBody as unknown as NonNullable<RequestInit['body']>, {
          status,
          statusText: res.statusMessage ?? '',
          headers: responseHeaders,
        });
      } catch (err) {
        res.destroy();
        fail(err instanceof Error ? err : new Error('Некорректный статус внешнего ответа'));
        return;
      }
      if (init.redirect === 'error' && status >= 300 && status < 400) {
        res.destroy();
        fail(new Error('Redirect encountered while redirects are not allowed'));
        return;
      }
      settled = true;
      resolve(response);
    });
    req.once('error', (err) => fail(err));
    if (init.signal) {
      if (init.signal.aborted) {
        req.destroy(abortError());
        return;
      }
      init.signal.addEventListener('abort', onAbort, { once: true });
    }
    req.end(body);
  });
}

export async function outboundFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: OutboundFetchOptions = {},
): Promise<Response> {
  const parsed = validateOutboundUrl(rawUrl, options);
  const ips = await assertSafeOutboundHost(parsed.hostname, options);
  return await requestPinned(parsed, ips, init, await bodyToBuffer(init.body));
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: OutboundFetchOptions = {},
): Promise<URL> {
  const parsed = validateOutboundUrl(rawUrl, options);
  await assertSafeOutboundHost(parsed.hostname, options);
  return parsed;
}
