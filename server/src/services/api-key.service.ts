import crypto from 'node:crypto';
import { db } from '../db/index.js';
import { HttpError } from '../utils/http.js';

export type ApiKeyScope = 'subscribers:read' | 'subscribers:token' | 'subscribers:write' | 'servers:read' | 'uptime:read' | 'metrics:read';

export const API_KEY_SCOPES: readonly ApiKeyScope[] = [
  'subscribers:read',
  'subscribers:token',
  'subscribers:write',
  'servers:read',
  'uptime:read',
  'metrics:read',
];

export interface ApiKeyInfo {
  id: number;
  name: string;
  key_prefix: string;
  scopes: ApiKeyScope[];
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface ValidatedApiKey {
  id: number;
  name: string;
  scopes: ApiKeyScope[];
}

interface ApiKeyRow {
  id: number;
  name: string;
  key_hash: string;
  key_prefix: string;
  scopes: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

const VALID_SCOPE_SET = new Set<string>(API_KEY_SCOPES);

function hashKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

function parseScopes(raw: string): ApiKeyScope[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((s): s is ApiKeyScope => typeof s === 'string' && VALID_SCOPE_SET.has(s));
  } catch {
    return [];
  }
}

function serialize(row: ApiKeyRow): ApiKeyInfo {
  return {
    id: row.id,
    name: row.name,
    key_prefix: row.key_prefix,
    scopes: parseScopes(row.scopes),
    last_used_at: row.last_used_at,
    expires_at: row.expires_at,
    created_at: row.created_at,
  };
}

const SCOPE_RULES: Record<ApiKeyScope, { methods: Set<string>; patterns: RegExp[] }> = {
  'subscribers:read': {
    methods: new Set(['GET', 'HEAD']),
    patterns: [/^\/api\/subscribers$/, /^\/api\/subscribers\/\d+$/],
  },
  'subscribers:token': {
    methods: new Set(['GET', 'HEAD']),
    patterns: [/^\/api\/subscribers$/, /^\/api\/subscribers\/\d+$/],
  },
  'subscribers:write': {
    methods: new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']),
    patterns: [
      /^\/api\/subscribers$/,
      /^\/api\/subscribers\/\d+$/,
      /^\/api\/subscribers\/\d+\/(servers|reset-token|reset-traffic)$/,
    ],
  },
  'servers:read': {
    methods: new Set(['GET', 'HEAD']),
    patterns: [/^\/api\/servers$/, /^\/api\/servers\/\d+$/],
  },
  'uptime:read': {
    methods: new Set(['GET', 'HEAD']),
    patterns: [/^\/api\/uptime$/, /^\/api\/uptime\/\d+\/checks$/],
  },
  'metrics:read': {
    methods: new Set(['GET', 'HEAD']),
    patterns: [/^\/api\/metrics$/],
  },
};

export class ApiKeyService {
  static isApiKeyToken(token: string): boolean {
    return token.startsWith('dpk_');
  }

  static normalizeScopes(input: unknown): ApiKeyScope[] {
    if (!Array.isArray(input) || input.length === 0) {
      throw new HttpError(400, 'Укажите хотя бы одно разрешение (scope) для API-ключа');
    }
    const result: ApiKeyScope[] = [];
    const seen = new Set<string>();
    for (const item of input) {
      if (typeof item !== 'string' || !VALID_SCOPE_SET.has(item)) {
        throw new HttpError(400, `Неизвестное разрешение API-ключа: ${String(item)}`);
      }
      if (!seen.has(item)) {
        seen.add(item);
        result.push(item as ApiKeyScope);
      }
    }
    return result;
  }

  static create(input: { name: string; scopes: unknown; expires_at?: string | null; created_by?: number | null }): { key: string; record: ApiKeyInfo } {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80) throw new HttpError(400, 'Укажите название API-ключа (1–80 символов)');
    const scopes = this.normalizeScopes(input.scopes);

    let expiresAt: string | null = null;
    if (input.expires_at !== undefined && input.expires_at !== null && input.expires_at !== '') {
      const ts = Date.parse(String(input.expires_at));
      if (!Number.isFinite(ts) || ts <= Date.now()) {
        throw new HttpError(400, 'Дата окончания API-ключа должна быть в будущем');
      }
      expiresAt = new Date(ts).toISOString();
    }

    const rawKey = `dpk_${crypto.randomBytes(24).toString('hex')}`;
    const keyHash = hashKey(rawKey);
    const keyPrefix = rawKey.slice(0, 12);

    const res = db.prepare(`
      INSERT INTO api_keys (name, key_hash, key_prefix, scopes, created_by, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(name, keyHash, keyPrefix, JSON.stringify(scopes), input.created_by ?? null, expiresAt);

    const row = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(res.lastInsertRowid) as unknown as ApiKeyRow;
    return { key: rawKey, record: serialize(row) };
  }

  static list(): ApiKeyInfo[] {
    const rows = db.prepare('SELECT * FROM api_keys ORDER BY id DESC').all() as unknown as ApiKeyRow[];
    return rows.map(serialize);
  }

  static revoke(id: number): void {
    const res = db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
    if (res.changes === 0) throw new HttpError(404, 'API-ключ не найден');
  }

  static validate(rawKey: string): ValidatedApiKey | null {
    if (!this.isApiKeyToken(rawKey)) return null;
    const row = db.prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(hashKey(rawKey)) as unknown as ApiKeyRow | undefined;
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
    db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
    return { id: row.id, name: row.name, scopes: parseScopes(row.scopes) };
  }

  static isAllowed(scopes: ApiKeyScope[], method: string, path: string): boolean {
    const upper = method.toUpperCase();
    for (const scope of scopes) {
      const rule = SCOPE_RULES[scope];
      if (rule && rule.methods.has(upper) && rule.patterns.some((re) => re.test(path))) {
        return true;
      }
    }
    return false;
  }
}
