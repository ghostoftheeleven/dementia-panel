import fs from 'node:fs';
import { dbFile } from '../config.js';
import { db, getSetting } from '../db/index.js';
import { MigrationService } from './migration.service.js';
import { SslService } from './ssl.service.js';
import { PANEL_VERSION } from './version.service.js';

export interface DiagnosticsReport {
  generated_at: string;
  panel: {
    version: string;
    node_version: string;
    platform: string;
    arch: string;
    uptime_seconds: number;
    schema_version: number;
    db_size_bytes: number | null;
  };
  counts: {
    servers_local: number;
    servers_remote: number;
    bridges: number;
    subscribers_active: number;
    subscribers_archived: number;
    uptime_monitors: number;
    plugins_installed: number;
    plugins_enabled: number;
  };
  plugins: Array<{
    id: string;
    version: string;
    enabled: boolean;
  }>;
  features: {
    https_active: boolean;
    backup_enabled: boolean;
    backup_provider: string;
    probes_enabled: boolean;
    status_page_enabled: boolean;
    migration_paused: boolean;
  };
  recent_warnings: Array<{
    id: number;
    level: string;
    type: string;
    message: string;
    created_at: string;
  }>;
}

function count(sql: string): number {
  const row = db.prepare(sql).get() as { count: number | bigint } | undefined;
  return Number(row?.count ?? 0);
}

function databaseSize(): number | null {
  try {
    if (!fs.existsSync(dbFile)) return null;
    return fs.statSync(dbFile).size;
  } catch {
    return null;
  }
}

export function sanitizeDiagnosticMessage(message: string): string {
  return String(message)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '***')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1***:***@')
    .replace(/\b(password|passwd|secret|token|access[_-]?token|refresh[_-]?token|private[_-]?key|api[_-]?key|apikey|recovery[_-]?key)(\s*[=:]\s*)([^\s,;]+)/gi, '$1$2***')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}(?![A-Za-z0-9._~+/=-])/gi, 'Bearer ***')
    .replace(/\bsub_[A-Za-z0-9_-]{6,}\b/g, 'sub_***')
    .replace(/\bdpk_[A-Za-z0-9_-]{6,}\b/g, 'dpk_***')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '***')
    .replace(/\b(?:[A-Z0-9]+_){2,}[A-Z0-9]+\b/g, '***')
    .replace(/(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{32,}(?![A-Za-z0-9+/=_-])/g, '***');
}

export function buildDiagnosticsReport(): DiagnosticsReport {
  const schema = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const plugins = db.prepare('SELECT id, version, enabled FROM installed_plugins ORDER BY id').all() as Array<{
    id: string;
    version: string;
    enabled: number;
  }>;
  const warnings = db.prepare(`
    SELECT id, level, type, message, created_at
    FROM events
    WHERE level IN ('warning', 'error') AND type NOT LIKE 'auth.%'
    ORDER BY id DESC
    LIMIT 50
  `).all() as Array<{
    id: number;
    level: string;
    type: string;
    message: string;
    created_at: string;
  }>;

  return {
    generated_at: new Date().toISOString(),
    panel: {
      version: PANEL_VERSION,
      node_version: process.version,
      platform: process.platform,
      arch: process.arch,
      uptime_seconds: Math.floor(process.uptime()),
      schema_version: Number(schema?.user_version ?? 0),
      db_size_bytes: databaseSize(),
    },
    counts: {
      servers_local: count('SELECT COUNT(*) AS count FROM servers WHERE remote_panel_id IS NULL'),
      servers_remote: count('SELECT COUNT(*) AS count FROM servers WHERE remote_panel_id IS NOT NULL'),
      bridges: count('SELECT COUNT(*) AS count FROM bridges'),
      subscribers_active: count('SELECT COUNT(*) AS count FROM subscribers WHERE archived = 0'),
      subscribers_archived: count('SELECT COUNT(*) AS count FROM subscribers WHERE archived != 0'),
      uptime_monitors: count('SELECT COUNT(*) AS count FROM uptime_monitors'),
      plugins_installed: count('SELECT COUNT(*) AS count FROM installed_plugins'),
      plugins_enabled: count('SELECT COUNT(*) AS count FROM installed_plugins WHERE enabled != 0'),
    },
    plugins: plugins.map((plugin) => ({
      id: plugin.id,
      version: plugin.version,
      enabled: Boolean(plugin.enabled),
    })),
    features: {
      https_active: SslService.isActive(),
      backup_enabled: getSetting('backup_enabled') === '1',
      backup_provider: getSetting('backup_provider') === 'google' ? 'google' : 'yandex',
      probes_enabled: getSetting('probe_enabled') === '1',
      status_page_enabled: getSetting('uptime_status_page_enabled') === '1',
      migration_paused: MigrationService.isBackgroundPaused(),
    },
    recent_warnings: warnings.map((event) => ({
      id: event.id,
      level: event.level,
      type: event.type,
      message: sanitizeDiagnosticMessage(event.message),
      created_at: event.created_at,
    })),
  };
}
