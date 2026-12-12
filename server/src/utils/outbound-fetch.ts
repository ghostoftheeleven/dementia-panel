import dns from 'node:dns/promises';
import net from 'node:net';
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
  return parsed.ipv6.every((part, index) => part === (index === 7 ? 1 : 0));
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const parsed = normalizeIp(ip);
  if (parsed.ipv4) return isPrivateIpv4(parsed.ipv4);
  if (!parsed.ipv6) return false;
  const mapped = mappedIpv4(parsed.ipv6);
  if (mapped) return isPrivateIpv4(mapped);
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

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: OutboundHostCheckOptions & { allowHttp?: boolean } = {},
): Promise<URL> {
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
  await assertSafeOutboundHost(parsed.hostname, options);
  return parsed;
}
