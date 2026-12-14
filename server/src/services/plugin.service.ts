import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import {
  OFFICIAL_CATALOG,
  OFFICIAL_CATALOG_URL,
  OFFICIAL_REPO_ID,
  PLUGIN_PERMISSIONS,
  type DockerInputSpec,
  type DockerServiceSpec,
  type PluginCatalogDocument,
  type PluginCategory,
  type PluginChangelogEntry,
  type PluginKind,
  type PluginManifest,
  type PluginPermission,
  type PluginRuntimeSpec,
} from '../plugins/official-catalog.js';
import { HttpError, readBodyLimited } from '../utils/http.js';
import { assertSafeOutboundUrl } from '../utils/outbound-fetch.js';
import { shellQuote } from '../utils/net.js';
import { SshService } from './ssh.service.js';
import { ProvisionService, runExclusive } from './provision.service.js';
import { EventService } from './event.service.js';
import { PluginRuntime, getUsedPortsForServer, type PluginMenuItem } from './plugin-runtime.service.js';
import { decryptSecret, encryptSecret } from './secrets.service.js';
import { PANEL_VERSION, parseVersion } from './version.service.js';

export const CURRENT_PLUGIN_SDK_VERSION = 5;

function isPanelVersionBelow(minVersion: string): boolean {
  const cur = parseVersion(PANEL_VERSION);
  const req = parseVersion(minVersion);
  if (!cur || !req) return false;
  for (let i = 0; i < 3; i++) {
    if (cur[i] !== req[i]) return cur[i] < req[i];
  }
  return false;
}

export interface PluginRepoRow {
  id: string;
  name: string;
  url: string | null;
  description: string | null;
  builtin: number;
  cached_catalog: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface InstalledPluginRow {
  id: string;
  repo_id: string;
  version: string;
  enabled: number;
  manifest_json: string;
  installed_at: string;
  updated_at: string;
}

export interface ServerPluginInstanceRow {
  server_id: number;
  plugin_id: string;
  container_name: string;
  config_json: string;
  status: string;
  last_error: string | null;
  installed_at: string;
  updated_at: string;
}

export interface CatalogPluginItem extends PluginManifest {
  repo_id: string;
  repo_name: string;
  repo_builtin: boolean;
  installed: boolean;
  enabled: boolean;
  installed_version: string | null;
  /** Версия Plugin SDK установленного манифеста (для сравнения при обновлении) */
  installed_sdk_version?: number;
  /** Разрешения, выданные установленной версии плагина */
  installed_permissions?: PluginPermission[];
  update_available: boolean;
  /** Установлен и проверен клиентский ESM-бандл (client.mjs) */
  has_client_bundle?: boolean;
  /** Декларативное меню, зарегистрированное загруженным runtime-плагином */
  menu?: PluginMenuItem[];
}

export interface PluginRepoInfo {
  id: string;
  name: string;
  url: string | null;
  description: string | null;
  builtin: boolean;
  plugin_count: number;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface ServerPluginInstanceInfo {
  plugin_id: string;
  name: string;
  short_description: string;
  version: string;
  container_name: string;
  status: 'not_installed' | 'running' | 'stopped' | 'missing' | 'error';
  last_error: string | null;
  outputs: { label: string; value: string }[];
}

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+([-.][a-zA-Z0-9.]+)?$/;
const DOCKER_IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]{1,180}$/i;
const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const VOLUME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}:\/[a-zA-Z0-9._/-]{1,120}$/;
const MEMORY_LIMIT_RE = /^\d+[kmg]$/i;
const CPUS_RE = /^\d+(\.\d+)?$/;
const CAP_DROP_RE = /^[A-Z_]{2,32}$/;
const CATEGORIES: ReadonlySet<string> = new Set(['vpn', 'service', 'network', 'utility']);
const KINDS: ReadonlySet<string> = new Set(['builtin', 'docker-service', 'runtime']);
const SDK5_PERMISSIONS: ReadonlySet<string> = new Set(PLUGIN_PERMISSIONS);
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

interface PluginVersionParts {
  core: [number, number, number];
  prerelease: string[];
}

function parsePluginVersion(version: string): PluginVersionParts | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-.]([a-zA-Z0-9.]+))?$/.exec(version);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
}

function compareNumericIdentifier(a: string, b: string): number {
  const na = a.replace(/^0+/, '') || '0';
  const nb = b.replace(/^0+/, '') || '0';
  if (na.length !== nb.length) return na.length - nb.length;
  return na === nb ? 0 : na > nb ? 1 : -1;
}

function comparePrerelease(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i] as string | undefined;
    const right = b[i] as string | undefined;
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const diff = compareNumericIdentifier(left, right);
      if (diff !== 0) return diff;
      continue;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return left > right ? 1 : -1;
  }
  return 0;
}

function compareVersions(a: string, b: string): number {
  const pa = parsePluginVersion(a);
  const pb = parsePluginVersion(b);
  if (!pa || !pb) return a === b ? 0 : a > b ? 1 : -1;
  for (let i = 0; i < 3; i++) {
    const diff = pa.core[i] - pb.core[i];
    if (diff !== 0) return diff;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

function validateDockerInputs(raw: unknown): DockerInputSpec[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 16) {
    throw new HttpError(400, 'Поле docker.inputs должно быть массивом (до 16 полей)');
  }
  const seen = new Set<string>();
  return raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'Некорректный элемент docker.inputs');
    const input = item as Record<string, unknown>;
    const key = typeof input.key === 'string' ? input.key : '';
    if (!ENV_KEY_RE.test(key)) throw new HttpError(400, `Некорректный ключ параметра docker.inputs: ${key || '(пустой)'}`);
    if (seen.has(key)) throw new HttpError(400, `Дублирующийся ключ параметра docker.inputs: ${key}`);
    seen.add(key);
    const label = typeof input.label === 'string' ? input.label.trim() : '';
    if (!label || label.length > 80) throw new HttpError(400, `У параметра ${key} должна быть подпись до 80 символов`);
    const type = input.type;
    if (type !== 'text' && type !== 'number' && type !== 'password' && type !== 'boolean') {
      throw new HttpError(400, `Неизвестный тип параметра ${key}`);
    }
    if (input.default !== undefined && (typeof input.default !== 'string' || input.default.length > 512)) {
      throw new HttpError(400, `Некорректное значение по умолчанию параметра ${key}`);
    }
    if (input.placeholder !== undefined && (typeof input.placeholder !== 'string' || input.placeholder.length > 128)) {
      throw new HttpError(400, `Некорректный placeholder параметра ${key}`);
    }
    if (input.required !== undefined && typeof input.required !== 'boolean') {
      throw new HttpError(400, `required параметра ${key} должен быть boolean`);
    }
    const hasMin = input.min !== undefined;
    const hasMax = input.max !== undefined;
    if ((hasMin || hasMax) && type !== 'number') throw new HttpError(400, `min/max допустимы только для числового параметра (${key})`);
    const min = hasMin ? Number(input.min) : undefined;
    const max = hasMax ? Number(input.max) : undefined;
    if ((hasMin && !Number.isFinite(min)) || (hasMax && !Number.isFinite(max))) {
      throw new HttpError(400, `min/max параметра ${key} должны быть числами`);
    }
    if (min !== undefined && max !== undefined && min > max) {
      throw new HttpError(400, `min больше max у параметра ${key}`);
    }
    return {
      key,
      label,
      type,
      default: input.default as string | undefined,
      placeholder: input.placeholder as string | undefined,
      required: input.required === true ? true : undefined,
      min,
      max,
    };
  });
}

function validateDockerSpec(raw: unknown, allowHostNetwork = false): DockerServiceSpec {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Для docker-service плагина обязателен блок docker');
  const d = raw as Record<string, unknown>;
  if (typeof d.image !== 'string' || !DOCKER_IMAGE_RE.test(d.image.trim())) {
    throw new HttpError(400, 'Некорректное имя Docker-образа в манифесте плагина');
  }
  const ports = Array.isArray(d.ports)
    ? d.ports.map((p) => {
        if (!p || typeof p !== 'object') throw new HttpError(400, 'Некорректное описание порта');
        const po = p as Record<string, unknown>;
        const host = Number(po.host);
        const container = Number(po.container);
        const protocol = po.protocol === undefined ? 'tcp' : po.protocol;
        if (!Number.isInteger(host) || host < 1 || host > 65535 || !Number.isInteger(container) || container < 1 || container > 65535) {
          throw new HttpError(400, 'Порты плагина должны быть в диапазоне 1–65535');
        }
        if (protocol !== 'tcp' && protocol !== 'udp') {
          throw new HttpError(400, 'Протокол порта должен быть tcp или udp');
        }
        return { host, container, protocol: protocol as 'tcp' | 'udp' };
      })
    : undefined;

  let env: Record<string, string> | undefined;
  if (d.env !== undefined) {
    if (!d.env || typeof d.env !== 'object' || Array.isArray(d.env)) {
      throw new HttpError(400, 'Поле docker.env должно быть объектом');
    }
    env = {};
    for (const [k, v] of Object.entries(d.env as Record<string, unknown>)) {
      if (!ENV_KEY_RE.test(k) || typeof v !== 'string' || v.length > 512) {
        throw new HttpError(400, `Некорректная переменная окружения ${k}`);
      }
      env[k] = v;
    }
  }

  let volumes: string[] | undefined;
  if (d.volumes !== undefined) {
    if (!Array.isArray(d.volumes)) throw new HttpError(400, 'Поле docker.volumes должно быть массивом');
    volumes = d.volumes.map((v) => {
      if (typeof v !== 'string' || !VOLUME_RE.test(v)) {
        throw new HttpError(400, `Некорректный том Docker: ${String(v)} (ожидается имя_тома:/путь)`);
      }
      return v;
    });
  }

  const network_mode = d.network_mode === undefined ? 'bridge' : d.network_mode;
  if (network_mode !== 'bridge' && network_mode !== 'host') {
    throw new HttpError(400, 'docker.network_mode должен быть bridge или host');
  }
  if (network_mode === 'host' && !allowHostNetwork) {
    throw new HttpError(400, 'Режим docker.network_mode: "host" запрещён для сторонних репозиториев');
  }

  const command = Array.isArray(d.command)
    ? d.command.map((arg) => {
        if (typeof arg !== 'string' || arg.length > 256) throw new HttpError(400, 'Некорректный аргумент docker.command');
        return arg;
      })
    : undefined;

  const output = Array.isArray(d.output)
    ? d.output.map((item) => {
        if (!item || typeof item !== 'object') throw new HttpError(400, 'Некорректный элемент docker.output');
        const o = item as Record<string, unknown>;
        if (typeof o.label !== 'string' || !o.label.trim() || typeof o.value !== 'string' || !o.value.trim()) {
          throw new HttpError(400, 'docker.output требует непустые label и value');
        }
        return { label: o.label.trim().slice(0, 64), value: o.value.trim().slice(0, 512) };
      })
    : undefined;

  const script_url = d.script_url !== undefined ? validateRepoUrl(d.script_url) : undefined;
  let script_sha256: string | undefined;
  if (d.script_sha256 !== undefined) {
    if (typeof d.script_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(d.script_sha256)) {
      throw new HttpError(400, 'docker.script_sha256 должен быть SHA-256 в hex (64 символа)');
    }
    script_sha256 = d.script_sha256.toLowerCase();
  }
  const read_only = d.read_only === true ? true : undefined;
  const inputs = validateDockerInputs(d.inputs);

  let memory_limit: string | undefined;
  if (d.memory_limit !== undefined) {
    if (typeof d.memory_limit !== 'string' || !MEMORY_LIMIT_RE.test(d.memory_limit.trim())) {
      throw new HttpError(400, 'docker.memory_limit должен иметь формат 128m, 512k или 2g');
    }
    memory_limit = d.memory_limit.trim().toLowerCase();
  }

  let cpus: string | undefined;
  if (d.cpus !== undefined) {
    if (typeof d.cpus !== 'string' || !CPUS_RE.test(d.cpus.trim())) {
      throw new HttpError(400, 'docker.cpus должен быть числом от 0.1 до 32');
    }
    const cpuValue = Number(d.cpus.trim());
    if (!Number.isFinite(cpuValue) || cpuValue < 0.1 || cpuValue > 32) {
      throw new HttpError(400, 'docker.cpus должен быть в диапазоне 0.1–32');
    }
    cpus = d.cpus.trim();
  }

  let cap_drop: string[] | undefined;
  if (d.cap_drop !== undefined) {
    if (!Array.isArray(d.cap_drop) || d.cap_drop.length > 16) {
      throw new HttpError(400, 'docker.cap_drop должен быть массивом (до 16 capabilities)');
    }
    const seenCaps = new Set<string>();
    cap_drop = d.cap_drop.map((cap) => {
      if (typeof cap !== 'string' || !CAP_DROP_RE.test(cap)) {
        throw new HttpError(400, `Некорректная capability в docker.cap_drop: ${String(cap)}`);
      }
      if (seenCaps.has(cap)) throw new HttpError(400, `Дублирующаяся capability в docker.cap_drop: ${cap}`);
      seenCaps.add(cap);
      return cap;
    });
  }

  return { image: d.image.trim(), ports, env, volumes, network_mode, command, script_url, script_sha256, read_only, inputs, memory_limit, cpus, cap_drop, output };
}

function validateSdk5Permissions(raw: unknown, pluginId: string): PluginPermission[] {
  if (raw === undefined) {
    throw new HttpError(400, `Runtime-плагин ${pluginId} на Plugin SDK v5 должен объявить permissions (можно пустой массив)`);
  }
  if (!Array.isArray(raw)) {
    throw new HttpError(400, `Поле permissions плагина ${pluginId} должно быть массивом строк`);
  }
  const seen = new Set<string>();
  const result: PluginPermission[] = [];
  for (const permission of raw) {
    if (typeof permission !== 'string' || permission.length === 0) {
      throw new HttpError(400, `Элементы permissions плагина ${pluginId} должны быть непустыми строками`);
    }
    if (!SDK5_PERMISSIONS.has(permission)) {
      throw new HttpError(400, `Неизвестное разрешение плагина ${pluginId}: ${permission}`);
    }
    if (seen.has(permission)) {
      throw new HttpError(400, `Дублирующееся разрешение плагина ${pluginId}: ${permission}`);
    }
    seen.add(permission);
    result.push(permission as PluginPermission);
  }
  return result;
}

export function validateManifest(raw: unknown, allowBuiltin = false): PluginManifest {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Некорректный манифест плагина');
  const m = raw as Record<string, unknown>;

  if (typeof m.id !== 'string' || !PLUGIN_ID_RE.test(m.id)) {
    throw new HttpError(400, `Некорректный идентификатор плагина: ${String(m.id)}`);
  }
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.trim().length > 80) {
    throw new HttpError(400, `У плагина ${m.id} должно быть название (до 80 символов)`);
  }
  if (typeof m.short_description !== 'string' || !m.short_description.trim() || m.short_description.trim().length > 200) {
    throw new HttpError(400, `У плагина ${m.id} должно быть краткое описание`);
  }
  const description = typeof m.description === 'string' && m.description.trim()
    ? m.description.trim().slice(0, 4000)
    : m.short_description.trim();
  const author = typeof m.author === 'string' && m.author.trim() ? m.author.trim().slice(0, 80) : 'Сторонний автор';
  if (typeof m.category !== 'string' || !CATEGORIES.has(m.category)) {
    throw new HttpError(400, `Неизвестная категория плагина ${m.id}`);
  }
  if (typeof m.version !== 'string' || !VERSION_RE.test(m.version)) {
    throw new HttpError(400, `Некорректная версия плагина ${m.id}: ${String(m.version)}`);
  }
  if (typeof m.kind !== 'string' || !KINDS.has(m.kind)) {
    throw new HttpError(400, `Неизвестный тип плагина ${m.id}`);
  }
  if ((m.kind === 'builtin' || m.kind === 'runtime') && !allowBuiltin) {
    throw new HttpError(400, `Сторонний репозиторий не может объявлять ${m.kind === 'runtime' ? 'runtime-плагин' : 'встроенный плагин'} (${m.id})`);
  }

  const changelog: PluginChangelogEntry[] = Array.isArray(m.changelog)
    ? m.changelog.slice(0, 50).map((entry) => {
        if (!entry || typeof entry !== 'object') throw new HttpError(400, `Некорректная запись changelog у ${m.id}`);
        const e = entry as Record<string, unknown>;
        if (typeof e.version !== 'string' || !VERSION_RE.test(e.version)) {
          throw new HttpError(400, `Некорректная версия в changelog у ${m.id}`);
        }
        const date = typeof e.date === 'string' ? e.date.slice(0, 32) : '';
        const changes = Array.isArray(e.changes)
          ? e.changes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim().slice(0, 300))
          : [];
        return { version: e.version, date, changes };
      })
    : [];

  const docker = m.kind === 'docker-service' ? validateDockerSpec(m.docker, allowBuiltin) : undefined;
  let sdk_version: number | undefined;
  if (m.sdk_version !== undefined) {
    const num = Number(m.sdk_version);
    if (!Number.isInteger(num) || num < 1 || num > 100) {
      throw new HttpError(400, `Некорректное поле sdk_version у плагина ${m.id}`);
    }
    sdk_version = num;
  }
  let min_panel_version: string | undefined;
  if (m.min_panel_version !== undefined) {
    if (typeof m.min_panel_version !== 'string' || !VERSION_RE.test(m.min_panel_version)) {
      throw new HttpError(400, `Некорректное поле min_panel_version у плагина ${m.id}`);
    }
    min_panel_version = m.min_panel_version;
  }
  const permissions = m.kind === 'runtime' && sdk_version === 5
    ? validateSdk5Permissions(m.permissions, m.id)
    : undefined;
  let runtime: PluginRuntimeSpec | undefined;
  if (m.runtime !== undefined) {
    if (!allowBuiltin) {
      throw new HttpError(400, `Сторонний репозиторий не может объявлять runtime-бандлы (${m.id})`);
    }
    if (!m.runtime || typeof m.runtime !== 'object') {
      throw new HttpError(400, `Некорректное поле runtime у плагина ${m.id}`);
    }
    const r = m.runtime as Record<string, unknown>;
    const shaRe = /^[0-9a-f]{64}$/i;
    const server_url = r.server_url !== undefined ? validateRepoUrl(r.server_url) : undefined;
    const server_sha256 = typeof r.server_sha256 === 'string' && shaRe.test(r.server_sha256) ? r.server_sha256.toLowerCase() : undefined;
    if (server_url && !server_sha256) throw new HttpError(400, `Для runtime.server_url у ${m.id} нужен SHA-256`);
    const client_url = r.client_url !== undefined ? validateRepoUrl(r.client_url) : undefined;
    const client_sha256 = typeof r.client_sha256 === 'string' && shaRe.test(r.client_sha256) ? r.client_sha256.toLowerCase() : undefined;
    if (client_url && !client_sha256) throw new HttpError(400, `Для runtime.client_url у ${m.id} нужен SHA-256`);
    if (server_url || client_url) runtime = { server_url, server_sha256, client_url, client_sha256 };
  }
  if (m.kind === 'runtime' && !runtime) {
    throw new HttpError(400, `Для runtime-плагина ${m.id} обязателен runtime.server_url или runtime.client_url`);
  }
  const provides = Array.isArray(m.provides)
    ? m.provides.filter((p): p is string => typeof p === 'string').slice(0, 16)
    : undefined;

  return {
    id: m.id,
    name: m.name.trim(),
    short_description: m.short_description.trim(),
    description,
    author,
    category: m.category as PluginCategory,
    version: m.version,
    kind: m.kind as PluginKind,
    provides,
    docker,
    runtime,
    sdk_version,
    permissions,
    min_panel_version,
    changelog,
  };
}

export function validateCatalog(raw: unknown, allowBuiltin = false): PluginCatalogDocument {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Каталог должен быть JSON-объектом');
  const c = raw as Record<string, unknown>;
  if (c.schema_version !== 1) throw new HttpError(400, 'Поддерживается только schema_version: 1');
  if (typeof c.name !== 'string' || !c.name.trim() || c.name.trim().length > 100) {
    throw new HttpError(400, 'У каталога должно быть название');
  }
  const description = typeof c.description === 'string' ? c.description.trim().slice(0, 400) : '';
  if (!Array.isArray(c.plugins) || c.plugins.length > 200) {
    throw new HttpError(400, 'Поле plugins должно быть массивом (до 200 плагинов)');
  }
  const seen = new Set<string>();
  const plugins = c.plugins.map((item) => {
    const manifest = validateManifest(item, allowBuiltin);
    if (seen.has(manifest.id)) throw new HttpError(400, `Дублирующийся плагин в каталоге: ${manifest.id}`);
    seen.add(manifest.id);
    return manifest;
  });
  return { schema_version: 1, name: c.name.trim(), description, plugins };
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1') return true;
  if (/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(host)) {
    return host.split('.').every((part) => Number(part) <= 255);
  }
  return false;
}

function validateRepoUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'Укажите URL каталога плагинов (catalog.json)');
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new HttpError(400, 'Некорректный URL репозитория плагинов');
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new HttpError(400, 'URL репозитория должен использовать https:// (http:// разрешён только для loopback-адресов)');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new HttpError(400, 'URL репозитория должен начинаться с https://');
  }
  return parsed.toString();
}

function renderTemplate(template: string, vars: { host: string; port: string; env: Record<string, string> }): string {
  return template
    .replaceAll('{{host}}', vars.host)
    .replaceAll('{{port}}', vars.port)
    .replace(/\{\{env\.([A-Z0-9_]+)\}\}/g, (_, key: string) => vars.env[key] ?? '');
}

function inputValueText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Значение текстового параметра должно быть строкой');
  if (value.length > 512) throw new HttpError(400, 'Значение параметра слишком длинное (максимум 512 символов)');
  return value;
}

function inputValueNumber(spec: DockerInputSpec, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(numeric)) throw new HttpError(400, `Параметр «${spec.label}» должен быть числом`);
  if ((spec.min !== undefined && numeric < spec.min) || (spec.max !== undefined && numeric > spec.max)) {
    const range = spec.min !== undefined && spec.max !== undefined ? `от ${spec.min} до ${spec.max}` : spec.min !== undefined ? `не меньше ${spec.min}` : `не больше ${spec.max}`;
    throw new HttpError(400, `Параметр «${spec.label}» должен быть ${range}`);
  }
  return String(numeric);
}

function inputValueBoolean(value: unknown): string {
  if (value === undefined || value === null || value === '') return '0';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(clean)) return '1';
    if (['0', 'false', 'no', 'off'].includes(clean)) return '0';
  }
  throw new HttpError(400, 'Значение параметра boolean должно быть true или false');
}

function normalizeDockerInputValues(
  specInputs: DockerInputSpec[] | undefined,
  rawInputs: unknown,
  previousInputs?: Record<string, string>,
): Record<string, string> {
  if (rawInputs !== undefined && (!rawInputs || typeof rawInputs !== 'object' || Array.isArray(rawInputs))) {
    throw new HttpError(400, 'Поле inputs должно быть объектом');
  }
  const rawObject = (rawInputs ?? {}) as Record<string, unknown>;
  const specs = specInputs ?? [];
  const declared = new Set(specs.map((item) => item.key));
  for (const key of Object.keys(rawObject)) {
    if (!declared.has(key)) throw new HttpError(400, `Неизвестный параметр плагина: ${key}`);
  }
  const normalized: Record<string, string> = {};
  for (const spec of specs) {
    const hasRaw = Object.prototype.hasOwnProperty.call(rawObject, spec.key);
    const hasPrevious = Boolean(previousInputs && Object.prototype.hasOwnProperty.call(previousInputs, spec.key));
    const rawValue = hasRaw ? rawObject[spec.key] : hasPrevious ? previousInputs![spec.key] : spec.default;
    let value: string;
    if (spec.type === 'number') value = inputValueNumber(spec, rawValue);
    else if (spec.type === 'boolean') value = inputValueBoolean(rawValue);
    else value = inputValueText(rawValue);
    if (spec.required && value === '') throw new HttpError(400, `Заполните обязательный параметр «${spec.label}»`);
    normalized[spec.key] = value;
  }
  return normalized;
}

function resolveEnv(
  specEnv: Record<string, string> | undefined,
  host: string,
  port: string,
  previousEnv?: Record<string, string>,
  inputs: Record<string, string> = {},
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [key, rawVal] of Object.entries(specEnv ?? {})) {
    // Секреты не перевыпускаются при переустановке: токены в уже выданных ссылках продолжают работать
    if (previousEnv && previousEnv[key] !== undefined && /\{\{secret:\d+\}\}/.test(rawVal)) {
      resolved[key] = previousEnv[key];
      continue;
    }
    let val = rawVal.replaceAll('{{host}}', host).replaceAll('{{port}}', port);
    val = val.replace(/\{\{input\.([A-Z0-9_]+)\}\}/g, (_, inputKey: string) => inputs[inputKey] ?? '');
    val = val.replace(/\{\{secret:(\d+)\}\}/g, (_, lenStr: string) => {
      const len = Math.min(64, Math.max(8, Number.parseInt(lenStr, 10) || 16));
      return crypto.randomBytes(len).toString('hex').slice(0, len);
    });
    resolved[key] = val;
  }
  // Одноимённый input управляет env-ключом целиком; посторонние input без шаблона в контейнер не попадают
  for (const [key, value] of Object.entries(inputs)) {
    if (Object.prototype.hasOwnProperty.call(resolved, key)) resolved[key] = value;
  }
  return resolved;
}

interface StoredInstanceConfig {
  env: Record<string, string>;
  inputs: Record<string, string>;
}

function copyStringMap(target: Record<string, string>, raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (ENV_KEY_RE.test(key) && typeof value === 'string') target[key] = value;
  }
}

function decryptConfigValue(value: string): string {
  if (!value) return '';
  try {
    return decryptSecret(value) ?? '';
  } catch {
    return '';
  }
}

function copyEncryptedMap(target: Record<string, string>, raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (ENV_KEY_RE.test(key) && typeof value === 'string') target[key] = decryptConfigValue(value);
  }
}

function encryptConfigMap(values: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    result[key] = value === '' ? '' : encryptSecret(value) ?? '';
  }
  return result;
}

function readInstanceConfig(configJson: string): StoredInstanceConfig {
  const result: StoredInstanceConfig = { env: {}, inputs: {} };
  try {
    const parsed = JSON.parse(configJson) as Record<string, unknown>;
    // env/inputs без суффикса — совместимость с установками до SDK v4
    copyStringMap(result.env, parsed.env);
    copyStringMap(result.inputs, parsed.inputs);
    copyEncryptedMap(result.env, parsed.env_enc);
    copyEncryptedMap(result.inputs, parsed.inputs_enc);
  } catch {
    // повреждённый config_json трактуется как пустой; при следующей установке он будет перезаписан
  }
  return result;
}

function writeInstanceConfig(config: StoredInstanceConfig): string {
  return JSON.stringify({
    env_enc: encryptConfigMap(config.env),
    inputs_enc: encryptConfigMap(config.inputs),
  });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Встроенные скрипты официальных docker-service плагинов, разворачиваемые на ноду по SSH через stdin */
const BUNDLED_PLUGIN_SCRIPTS: Record<string, { scriptFile: string; hostDir: string; containerPath: string; readOnly?: boolean }> = {
  'midnight-protocol': {
    scriptFile: 'midnight-protocol.py',
    hostDir: '/opt/dementia-plugins/midnight-protocol',
    containerPath: '/app/app.py',
    readOnly: true,
  },
};

function containerNameFor(pluginId: string): string {
  if (/^[a-z0-9-]+$/.test(pluginId)) return `dementia-plg-${pluginId}`;
  const sanitized = pluginId.replace(/[^a-z0-9-]/g, '-');
  const hash8 = crypto.createHash('sha256').update(pluginId).digest('hex').slice(0, 8);
  return `dementia-plg-${sanitized}-${hash8}`;
}

function resolveDockerVolumeArg(vol: string, pluginId: string, isOfficial: boolean): string {
  if (isOfficial) return vol;
  const idx = vol.indexOf(':');
  if (idx <= 0) return vol;
  const name = vol.slice(0, idx);
  const rest = vol.slice(idx);
  const prefix = `${containerNameFor(pluginId)}-`;
  if (name.startsWith(prefix)) return vol;
  return `${prefix}${name}${rest}`;
}

const MAX_SCRIPT_BYTES = 512 * 1024;

/** Операции установки/обновления/удаления одного плагина выполняются последовательно */
export function runPluginExclusive<T>(pluginId: string, fn: () => Promise<T>): Promise<T> {
  return runExclusive(`plugin:${pluginId}`, fn);
}

function officialCatalogUrl(): string {
  return process.env.DEMENTIA_OFFICIAL_PLUGINS_URL?.trim() || OFFICIAL_CATALOG_URL;
}

function pluginHostDir(pluginId: string): string {
  return `/opt/dementia-plugins/${pluginId.replace(/[^a-z0-9._-]/g, '-')}`;
}

/**
 * Проверяет объявленные docker-плагином порты по общему реестру занятых портов ноды.
 * Реестр включает SSH, VPN, запасные порты, CDN, другие docker-плагины и порты,
 * зарезервированные загруженными runtime-плагинами.
 */
function assertPluginPortsFree(
  server: ServerRow,
  spec: DockerServiceSpec,
  pluginId: string,
): void {
  const declared = spec.ports ?? [];
  if (declared.length === 0) return;

  const taken = new Map<string, string>();
  for (const used of getUsedPortsForServer(server, pluginId)) {
    const key = `${used.port}/${used.protocol}`;
    if (!taken.has(key)) taken.set(key, used.owner);
  }

  for (const p of declared) {
    const proto = p.protocol ?? 'tcp';
    const occupant = taken.get(`${p.host}/${proto}`);
    if (occupant) {
      throw new HttpError(409, `Порт ${p.host}/${proto} на ноде уже занят: ${occupant}`);
    }
  }
}

export class PluginService {
  /** Загружает и валидирует JSON-каталог по URL (builtin разрешён только для официального репозитория) */
  static async fetchRemoteCatalog(url: string, allowBuiltin = false): Promise<PluginCatalogDocument> {
    const parsedUrl = new URL(url);
    const allowLoopback = isLoopbackHost(parsedUrl.hostname) || process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    await assertSafeOutboundUrl(url, { allowHttp: allowLoopback, allowLoopback, allowPrivate: false });
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new HttpError(502, `Не удалось загрузить каталог: ${err instanceof Error ? err.message : 'сетевая ошибка'}`);
    }
    if (!response.ok) {
      throw new HttpError(502, `Репозиторий ответил ошибкой HTTP ${response.status}`);
    }
    const text = (await readBodyLimited(response, MAX_CATALOG_BYTES, 'Файл каталога')).toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'Репозиторий вернул некорректный JSON');
    }
    return validateCatalog(parsed, allowBuiltin);
  }

  private static loadRepoPlugins(repo: PluginRepoRow): PluginManifest[] {
    if (repo.cached_catalog) {
      try {
        const doc = JSON.parse(repo.cached_catalog) as PluginCatalogDocument;
        if (Array.isArray(doc.plugins)) return doc.plugins;
      } catch {
        // при повреждённом кэше ниже сработает резерв для официального каталога
      }
    }
    if (repo.id === OFFICIAL_REPO_ID || repo.builtin) {
      return OFFICIAL_CATALOG.plugins;
    }
    return [];
  }

  static listRepos(): PluginRepoInfo[] {
    const rows = db.prepare('SELECT * FROM plugin_repos ORDER BY builtin DESC, created_at ASC').all() as unknown as PluginRepoRow[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      url: r.id === OFFICIAL_REPO_ID ? (r.url || officialCatalogUrl()) : r.url,
      description: r.description,
      builtin: Boolean(r.builtin),
      plugin_count: this.loadRepoPlugins(r).length,
      last_synced_at: r.last_synced_at,
      last_error: r.last_error,
    }));
  }

  static async addRepo(rawUrl: unknown): Promise<PluginRepoInfo> {
    const url = validateRepoUrl(rawUrl);
    const existing = db.prepare('SELECT id FROM plugin_repos WHERE url = ?').get(url);
    if (existing) throw new HttpError(409, 'Этот репозиторий уже добавлен');

    const catalog = await this.fetchRemoteCatalog(url);
    const id = `repo-${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO plugin_repos (id, name, url, description, builtin, cached_catalog, last_synced_at, last_error)
      VALUES (?, ?, ?, ?, 0, ?, ?, NULL)
    `).run(id, catalog.name, url, catalog.description, JSON.stringify(catalog), now);

    EventService.log('info', 'plugin.repo.added', `Добавлен репозиторий плагинов «${catalog.name}»`);
    return {
      id,
      name: catalog.name,
      url,
      description: catalog.description,
      builtin: false,
      plugin_count: catalog.plugins.length,
      last_synced_at: now,
      last_error: null,
    };
  }

  static async syncRepo(repoId: string): Promise<PluginRepoInfo> {
    const repo = db.prepare('SELECT * FROM plugin_repos WHERE id = ?').get(repoId) as PluginRepoRow | undefined;
    if (!repo) throw new HttpError(404, 'Репозиторий не найден');
    const isOfficial = repo.id === OFFICIAL_REPO_ID || Boolean(repo.builtin);
    const targetUrl = isOfficial ? officialCatalogUrl() : repo.url;
    if (!targetUrl) {
      throw new HttpError(400, 'У репозитория не указан URL');
    }

    try {
      const catalog = await this.fetchRemoteCatalog(validateRepoUrl(targetUrl), isOfficial);
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE plugin_repos
        SET name = ?, url = ?, description = ?, cached_catalog = ?, last_synced_at = ?, last_error = NULL
        WHERE id = ?
      `).run(catalog.name, targetUrl, catalog.description, JSON.stringify(catalog), now, repoId);

      return {
        id: repo.id,
        name: catalog.name,
        url: targetUrl,
        description: catalog.description,
        builtin: isOfficial,
        plugin_count: catalog.plugins.length,
        last_synced_at: now,
        last_error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      db.prepare('UPDATE plugin_repos SET last_error = ? WHERE id = ?').run(msg, repoId);
      throw err;
    }
  }

  /** Фоновая синхронизация официального каталога из публичного репозитория (ошибки не роняют панель) */
  static async syncOfficialQuietly(): Promise<void> {
    try {
      await this.syncRepo(OFFICIAL_REPO_ID);
    } catch {
      // при отсутствии сети панель продолжает работать на кэше/стартовом снимке
    }
  }

  static deleteRepo(repoId: string): void {
    const repo = db.prepare('SELECT * FROM plugin_repos WHERE id = ?').get(repoId) as PluginRepoRow | undefined;
    if (!repo) throw new HttpError(404, 'Репозиторий не найден');
    if (repo.builtin) throw new HttpError(400, 'Официальный каталог нельзя удалить');
    db.prepare('DELETE FROM plugin_repos WHERE id = ?').run(repoId);
    EventService.log('info', 'plugin.repo.deleted', `Удалён репозиторий плагинов «${repo.name}»`);
  }

  static checkRequirements(target: string) {
    const version = target.replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new HttpError(400, 'Некорректная версия панели');
    const rows = db.prepare('SELECT id, version, manifest_json FROM installed_plugins ORDER BY id').all() as unknown as InstalledPluginRow[];
    return rows.map(row => {
      const info = { id: row.id, version: row.version };
      try {
        const manifest = JSON.parse(row.manifest_json) as PluginManifest;
        const minimum = manifest.min_panel_version;
        const sdk = manifest.sdk_version ?? 1;
        if (manifest.id !== row.id || manifest.version !== row.version || !Number.isInteger(sdk) || sdk < 1 ||
            (minimum !== undefined && (typeof minimum !== 'string' || !VERSION_RE.test(minimum)))) throw new Error();
        return { ...info, minimum, sdk, meets_minimum: !minimum || compareVersions(version, minimum) >= 0 };
      } catch {
        return { ...info, meets_minimum: null };
      }
    });
  }

  static getCatalog(): CatalogPluginItem[] {
    const repos = db.prepare('SELECT * FROM plugin_repos ORDER BY builtin DESC, created_at ASC').all() as unknown as PluginRepoRow[];
    const installedRows = db.prepare('SELECT * FROM installed_plugins').all() as unknown as InstalledPluginRow[];
    const installedMap = new Map(installedRows.map((r) => [r.id, r]));

    const items: CatalogPluginItem[] = [];
    const seen = new Set<string>();

    for (const repo of repos) {
      for (const manifest of this.loadRepoPlugins(repo)) {
        if (seen.has(manifest.id)) continue;
        seen.add(manifest.id);
        const inst = installedMap.get(manifest.id);
        let installedManifest: PluginManifest | null = null;
        if (inst) {
          try {
            installedManifest = JSON.parse(inst.manifest_json) as PluginManifest;
          } catch {
            installedManifest = null;
          }
        }
        const runtimeMenu = PluginRuntime.getPluginMenu(manifest.id);
        items.push({
          ...manifest,
          repo_id: repo.id,
          repo_name: repo.name,
          repo_builtin: Boolean(repo.builtin),
          installed: Boolean(inst),
          enabled: inst ? Boolean(inst.enabled) : false,
          installed_version: inst?.version ?? null,
          ...(installedManifest ? {
            installed_sdk_version: installedManifest.sdk_version ?? 1,
            ...(Array.isArray(installedManifest.permissions) ? { installed_permissions: installedManifest.permissions } : {}),
          } : {}),
          update_available: inst ? compareVersions(manifest.version, inst.version) > 0 : false,
          has_client_bundle: Boolean(inst && inst.enabled && PluginRuntime.getClientBundlePath(manifest.id)),
          ...(runtimeMenu.length > 0 ? { menu: runtimeMenu } : {}),
        });
      }
    }

    // Установленные плагины, чей сторонний репозиторий был удалён, всё равно остаются видимы
    for (const inst of installedRows) {
      if (seen.has(inst.id)) continue;
      let parsed: PluginManifest | null = null;
      try {
        parsed = JSON.parse(inst.manifest_json) as PluginManifest;
      } catch {
        parsed = null;
      }
      if (!parsed || !parsed.id) continue;
      const runtimeMenu = PluginRuntime.getPluginMenu(parsed.id);
      items.push({
        ...parsed,
        repo_id: inst.repo_id,
        repo_name: 'Установлен локально',
        repo_builtin: false,
        installed: true,
        enabled: Boolean(inst.enabled),
        installed_version: inst.version,
        update_available: false,
        ...(runtimeMenu.length > 0 ? { menu: runtimeMenu } : {}),
      });
    }

    return items;
  }

  static getPlugin(id: string): CatalogPluginItem {
    const item = this.getCatalog().find((p) => p.id === id);
    if (!item) throw new HttpError(404, 'Плагин не найден в каталоге');
    return item;
  }

  static getInstalledIds(): string[] {
    const rows = db.prepare('SELECT id FROM installed_plugins WHERE enabled = 1').all() as unknown as { id: string }[];
    return rows.map((r) => r.id);
  }

  static isEnabled(id: string): boolean {
    return Boolean(db.prepare('SELECT 1 FROM installed_plugins WHERE id = ? AND enabled = 1').get(id));
  }

  static async installPlugin(id: string): Promise<CatalogPluginItem> {
    return runPluginExclusive(id, async () => {
      const item = this.getPlugin(id);
      const now = new Date().toISOString();
      const manifest: PluginManifest = {
        id: item.id,
        name: item.name,
        short_description: item.short_description,
        description: item.description,
        author: item.author,
        category: item.category,
        version: item.version,
        kind: item.kind,
        provides: item.provides,
        docker: item.docker,
        runtime: item.runtime,
        sdk_version: item.sdk_version,
        permissions: item.permissions,
        min_panel_version: item.min_panel_version,
        changelog: item.changelog,
      };

      if (manifest.sdk_version && manifest.sdk_version > CURRENT_PLUGIN_SDK_VERSION) {
        throw new HttpError(
          409,
          `Плагин «${item.name}» требует Plugin SDK v${manifest.sdk_version} (текущая панель поддерживает SDK v${CURRENT_PLUGIN_SDK_VERSION}). Обновите панель.`,
        );
      }
      if (manifest.min_panel_version && isPanelVersionBelow(manifest.min_panel_version)) {
        throw new HttpError(
          409,
          `Плагин «${item.name}» требует Dementia Panel версии не ниже v${manifest.min_panel_version} (установлена ${PANEL_VERSION}). Обновите панель.`,
        );
      }

      if (manifest.kind === 'runtime' && !manifest.runtime) {
        throw new HttpError(400, 'Каталог не содержит runtime-бандлы плагина. Обновите официальный репозиторий плагинов.');
      }
      const persistManifest = () => {
        db.prepare(`
          INSERT INTO installed_plugins (id, repo_id, version, enabled, manifest_json, installed_at, updated_at)
          VALUES (?, ?, ?, 1, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            repo_id = excluded.repo_id,
            version = excluded.version,
            enabled = 1,
            manifest_json = excluded.manifest_json,
            updated_at = excluded.updated_at
        `).run(item.id, item.repo_id, item.version, JSON.stringify(manifest), now, now);
      };

      if (manifest.runtime) {
        await PluginRuntime.installBundles(item.id, item.version, manifest.runtime, persistManifest, {
          sdk_version: manifest.sdk_version,
          permissions: manifest.permissions,
        });
      } else {
        persistManifest();
      }

      EventService.log('info', 'plugin.installed', `Установлен плагин «${item.name}» (${item.version})`);
      return this.getPlugin(id);
    });
  }

  static async uninstallPlugin(id: string): Promise<void> {
    return runPluginExclusive(id, async () => {
      const inst = db.prepare('SELECT * FROM installed_plugins WHERE id = ?').get(id) as InstalledPluginRow | undefined;
      if (!inst) throw new HttpError(404, 'Плагин не установлен');

      // Плагин нельзя отключить, пока он используется нодами: сервисы на них остались бы без управления.
      // Проверка протокольных нод выполняется ядром для любой версии манифеста (builtin или runtime),
      // а дополнительные блокирующие ноды runtime-плагины сообщают через PluginRuntime.registerUninstallBlocker.
      const namesOf = (rows: { name: string }[]) => rows.map((r) => `«${r.name}»`).join(', ');
      let installedKind: string | undefined;
      let installedHasServerBundle = false;
      try {
        const installedManifest = JSON.parse(inst.manifest_json) as { kind?: string; runtime?: { server_url?: string } };
        installedKind = installedManifest.kind;
        installedHasServerBundle = Boolean(installedManifest.runtime?.server_url);
      } catch {
        installedKind = undefined;
      }

      if (id === 'amneziawg' || id === 'vless-reality') {
        const rows = id === 'amneziawg'
          ? db
            .prepare("SELECT name FROM servers WHERE (protocol IS NULL OR protocol = 'awg') AND status != 'uninstalled' ORDER BY id LIMIT 5")
            .all() as unknown as { name: string }[]
          : db
            .prepare("SELECT name FROM servers WHERE protocol = 'vless' AND status != 'uninstalled' ORDER BY id LIMIT 5")
            .all() as unknown as { name: string }[];
        if (rows.length > 0) {
          const label = id === 'amneziawg' ? 'Сначала удалите ноды AmneziaWG' : 'Сначала удалите ноды VLESS';
          throw new HttpError(409, `${label}: ${namesOf(rows)}`);
        }
      }

      // Если объявленный server_url runtime-модуль не загрузился, его хуки недоступны и панель не может
      // узнать, какие ноды он обслуживает. Удаление в таком состоянии запрещено (fail-closed), иначе сервисы
      // остались бы на нодах без управляющего плагина.
      if (installedKind === 'runtime' && installedHasServerBundle && !PluginRuntime.hasLoadedServer(id)) {
        throw new HttpError(409, 'Нельзя удалить runtime-плагин: его серверный модуль не загружен. Перезапустите панель или переустановите плагин, затем повторите удаление.');
      }

      const rows = db
        .prepare(`
          SELECT srv.id AS serverId, srv.name FROM server_plugin_instances spi
          JOIN servers srv ON srv.id = spi.server_id
          WHERE spi.plugin_id = ? ORDER BY srv.id LIMIT 5
        `)
        .all(id) as unknown as { serverId: number; name: string }[];
      const blockers = PluginRuntime.getUninstallBlockers(id);
      const seen = new Set<number>();
      const usedOn = [...rows, ...blockers].filter((row) => {
        if (seen.has(row.serverId)) return false;
        seen.add(row.serverId);
        return true;
      }).slice(0, 5);
      if (usedOn.length > 0) {
        throw new HttpError(409, `Сначала удалите плагин с нод: ${namesOf(usedOn)}`);
      }

      await PluginRuntime.removeBundles(id);
      db.prepare('DELETE FROM installed_plugins WHERE id = ?').run(id);
      EventService.log('info', 'plugin.uninstalled', `Отключён плагин «${id}»`);
    });
  }

  // ============================================================================
  // Движок декларативных docker-service плагинов на удалённых нодах по SSH
  // ============================================================================

  /**
   * Манифест установленной версии плагина из installed_plugins.manifest_json.
   * Устаревшие строки '{}' (миграция v26) не содержат docker — тогда берётся элемент каталога.
   */
  private static installedManifest(pluginId: string): PluginManifest | null {
    const row = db.prepare('SELECT manifest_json FROM installed_plugins WHERE id = ?').get(pluginId) as
      | { manifest_json: string }
      | undefined;
    let parsed: Partial<PluginManifest> | null = null;
    if (row) {
      try {
        parsed = JSON.parse(row.manifest_json) as Partial<PluginManifest>;
      } catch {
        parsed = null;
      }
    }
    if (parsed && parsed.id && (parsed.kind !== 'docker-service' || parsed.docker)) {
      return parsed as PluginManifest;
    }
    const catalogItem = this.getCatalog().find((item) => item.id === pluginId);
    if (catalogItem) {
      const { id, name, short_description, description, author, category, version, kind, provides, docker, runtime, sdk_version, permissions, min_panel_version, changelog } = catalogItem;
      return { id, name, short_description, description, author, category, version, kind, provides, docker, runtime, sdk_version, permissions, min_panel_version, changelog };
    }
    return parsed && parsed.id ? (parsed as PluginManifest) : null;
  }

  static listServerPlugins(serverId: number): ServerPluginInstanceInfo[] {
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
    if (!server || server.remote_panel_id) return [];

    const installedDocker = this.getCatalog().filter((p) => p.installed && p.enabled && p.kind === 'docker-service' && p.docker);
    const instances = db.prepare('SELECT * FROM server_plugin_instances WHERE server_id = ?').all(serverId) as unknown as ServerPluginInstanceRow[];
    const instMap = new Map(instances.map((i) => [i.plugin_id, i]));

    return installedDocker.map((plugin) => {
      const row = instMap.get(plugin.id);
      const spec = this.installedManifest(plugin.id)?.docker ?? plugin.docker!;
      const primaryPort = String(spec.ports?.[0]?.host ?? '');
      const env = row ? readInstanceConfig(row.config_json).env : {};
      const outputs = row
        ? (spec.output ?? []).map((o) => ({
            label: o.label,
            value: renderTemplate(o.value, { host: server.host, port: primaryPort, env }),
          }))
        : [];
      const st = row?.status;
      const status: ServerPluginInstanceInfo['status'] =
        st === 'running' || st === 'stopped' || st === 'missing' || st === 'error'
          ? st
          : row
            ? 'running'
            : 'not_installed';

      return {
        plugin_id: plugin.id,
        name: plugin.name,
        short_description: plugin.short_description,
        version: plugin.installed_version ?? plugin.version,
        container_name: row?.container_name ?? containerNameFor(plugin.id),
        status,
        last_error: row?.last_error ?? null,
        outputs,
      };
    });
  }

  static async installOnServer(serverId: number, pluginId: string, rawInputs?: unknown): Promise<ServerPluginInstanceInfo> {
    return runPluginExclusive(pluginId, () => this.installOnServerInternal(serverId, pluginId, rawInputs, false));
  }

  private static async installOnServerInternal(serverId: number, pluginId: string, rawInputs: unknown, pullFirst: boolean): Promise<ServerPluginInstanceInfo> {
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
    if (!server) throw new HttpError(404, 'Сервер не найден');
    if (server.remote_panel_id) throw new HttpError(400, 'Нельзя устанавливать плагины на ноду партнёра');

    const plugin = this.getPlugin(pluginId);
    if (!plugin.installed || !plugin.enabled) throw new HttpError(400, 'Сначала установите плагин в каталоге панели');
    if (plugin.kind !== 'docker-service' || !plugin.docker) {
      throw new HttpError(400, 'Этот плагин управляется встроенным модулем панели');
    }

    const spec = this.installedManifest(plugin.id)?.docker ?? plugin.docker;
    const isOfficialPlugin = plugin.repo_id === OFFICIAL_REPO_ID;
    const container = containerNameFor(plugin.id);
    const primaryPort = String(spec.ports?.[0]?.host ?? '');
    const existingRow = db
      .prepare('SELECT config_json FROM server_plugin_instances WHERE server_id = ? AND plugin_id = ?')
      .get(serverId, plugin.id) as { config_json: string } | undefined;
    const previousConfig = existingRow ? readInstanceConfig(existingRow.config_json) : undefined;
    const inputs = normalizeDockerInputValues(spec.inputs, rawInputs, previousConfig?.inputs);
    const env = resolveEnv(spec.env, server.host, primaryPort, previousConfig?.env, inputs);
    const instanceConfig: StoredInstanceConfig = { env, inputs };
    const bundled = BUNDLED_PLUGIN_SCRIPTS[plugin.id];
    const hasScript = Boolean(spec.script_url || bundled);
    const hostDir = bundled?.hostDir ?? pluginHostDir(plugin.id);
    const containerPath = bundled?.containerPath ?? '/app/app.py';
    const useReadOnly = Boolean(spec.read_only || bundled?.readOnly);

    const runArgs: string[] = [
      'docker run -d --restart unless-stopped',
      `--name ${shellQuote(container)}`,
      `--label ${shellQuote('dementia.managed=1')}`,
      `--label ${shellQuote(`dementia.plugin=${plugin.id}`)}`,
    ];
    if (useReadOnly) {
      runArgs.push('--read-only', '--tmpfs /tmp:rw,noexec,nosuid,size=128m');
    }
    if (spec.memory_limit) runArgs.push(`--memory ${shellQuote(spec.memory_limit)}`);
    if (spec.cpus) runArgs.push(`--cpus ${shellQuote(spec.cpus)}`);
    for (const cap of spec.cap_drop ?? []) runArgs.push(`--cap-drop ${shellQuote(cap)}`);
    if (spec.network_mode === 'host') {
      runArgs.push('--network host');
    } else {
      for (const p of spec.ports ?? []) {
        const proto = p.protocol ?? 'tcp';
        runArgs.push(`-p ${shellQuote(`${p.host}:${p.container}/${proto}`)}`);
      }
    }
    for (const [k, v] of Object.entries(env)) {
      runArgs.push(`-e ${shellQuote(`${k}=${v}`)}`);
    }
    if (hasScript) {
      runArgs.push(`-v ${shellQuote(`${hostDir}/app.py:${containerPath}:ro`)}`);
    }
    for (const vol of spec.volumes ?? []) {
      runArgs.push(`-v ${shellQuote(resolveDockerVolumeArg(vol, plugin.id, isOfficialPlugin))}`);
    }
    runArgs.push(shellQuote(spec.image));
    for (const arg of spec.command ?? []) {
      runArgs.push(shellQuote(arg));
    }

    // Источник скрипта: скачанный по script_url допускается только с закреплённым SHA-256;
    // подмена содержимого — жёсткая ошибка без отката на встроенную копию, сбой сети — откат, если копия есть
    const readBundledScript = () => fs.readFileSync(path.resolve(__dirname, '../scripts', bundled!.scriptFile), 'utf8');
    let scriptContent: string | null = null;
    if (spec.script_url && spec.script_sha256) {
      const repoRow = db.prepare('SELECT url FROM plugin_repos WHERE id = ?').get(plugin.repo_id) as { url: string | null } | undefined;
      let repoIsLoopback = false;
      if (repoRow?.url) {
        try {
          repoIsLoopback = isLoopbackHost(new URL(repoRow.url).hostname);
        } catch {
          repoIsLoopback = false;
        }
      }
      const allowScriptLoopback = repoIsLoopback || (process.env.VITEST === 'true' && isOfficialPlugin);
      await assertSafeOutboundUrl(spec.script_url, {
        allowHttp: allowScriptLoopback,
        allowLoopback: allowScriptLoopback,
        allowPrivate: false,
      });
      let buf: Buffer | null = null;
      let networkError: string | null = null;
      try {
        const resp = await fetch(spec.script_url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        buf = await readBodyLimited(resp, MAX_SCRIPT_BYTES, 'Скрипт плагина');
      } catch (err) {
        networkError = err instanceof Error ? err.message : 'ошибка сети';
      }
      if (buf) {
        const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
        if (actualSha !== spec.script_sha256.toLowerCase()) {
          throw new HttpError(502, `Контрольная сумма SHA-256 скрипта «${plugin.name}» не совпала — установка запрещена`);
        }
        scriptContent = buf.toString('utf8');
      } else if (bundled) {
        scriptContent = readBundledScript();
      } else {
        throw new HttpError(502, `Не удалось загрузить скрипт плагина: ${networkError ?? 'ошибка сети'}`);
      }
    } else if (spec.script_url) {
      if (!bundled) {
        throw new HttpError(400, 'Скрипт плагина не закреплён SHA-256 (script_sha256) — установка запрещена');
      }
      scriptContent = readBundledScript();
    } else if (bundled) {
      scriptContent = readBundledScript();
    }

    const credentials = ProvisionService.getCredentials(server);
    const sudo = SshService.sudo(credentials);

    await runExclusive(serverId, async () => {
      assertPluginPortsFree(server, spec, plugin.id);
      if (pullFirst) {
        const pull = await SshService.executeCommand(credentials, `${sudo}docker pull ${shellQuote(spec.image)}`, { timeoutMs: 300_000 });
        if (pull.code !== 0) {
          const errText = pull.stderr.trim() || `код ${pull.code}`;
          throw new HttpError(502, `Не удалось обновить образ «${spec.image}»: ${errText}`);
        }
      }
      if (scriptContent !== null) {
        const uploadCmd = `${sudo}mkdir -p ${shellQuote(hostDir)} && ${sudo}tee ${shellQuote(`${hostDir}/app.py`)} >/dev/null && ${sudo}chmod 644 ${shellQuote(`${hostDir}/app.py`)}`;
        const up = await SshService.executeCommand(credentials, uploadCmd, { input: scriptContent, timeoutMs: 30_000 });
        if (up.code !== 0) {
          const errText = up.stderr.trim() || `код ${up.code}`;
          throw new HttpError(502, `Не удалось загрузить скрипт «${plugin.name}»: ${errText}`);
        }
      }
      const cmd = [
        `${sudo}docker rm -f ${shellQuote(container)} >/dev/null 2>&1 || true`,
        `${sudo}${runArgs.join(' ')}`,
      ].join(' && ');
      const res = await SshService.executeCommand(credentials, cmd, { timeoutMs: 120_000 });
      if (res.code !== 0) {
        const errText = res.stderr.trim() || `код ${res.code}`;
        db.prepare(`
          INSERT INTO server_plugin_instances (server_id, plugin_id, container_name, config_json, status, last_error, updated_at)
          VALUES (?, ?, ?, ?, 'error', ?, datetime('now'))
          ON CONFLICT(server_id, plugin_id) DO UPDATE SET status = 'error', last_error = excluded.last_error, updated_at = excluded.updated_at
        `).run(serverId, plugin.id, container, writeInstanceConfig(instanceConfig), errText);
        throw new HttpError(502, `Не удалось запустить «${plugin.name}»: ${errText}`);
      }

      db.prepare(`
        INSERT INTO server_plugin_instances (server_id, plugin_id, container_name, config_json, status, last_error, updated_at)
        VALUES (?, ?, ?, ?, 'running', NULL, datetime('now'))
        ON CONFLICT(server_id, plugin_id) DO UPDATE SET
          container_name = excluded.container_name,
          config_json = excluded.config_json,
          status = 'running',
          last_error = NULL,
          updated_at = excluded.updated_at
      `).run(serverId, plugin.id, container, writeInstanceConfig(instanceConfig));
    });

    EventService.log(
      'info',
      pullFirst ? 'server.plugin.updated' : 'server.plugin.installed',
      pullFirst ? `На ноде «${server.name}» обновлён плагин «${plugin.name}»` : `На ноду «${server.name}» установлен плагин «${plugin.name}»`,
      { kind: 'server', id: serverId },
    );
    return this.listServerPlugins(serverId).find((p) => p.plugin_id === plugin.id)!;
  }

  private static dockerInstanceContext(serverId: number, pluginId: string): {
    server: ServerRow;
    plugin: CatalogPluginItem;
    spec: DockerServiceSpec;
    row: ServerPluginInstanceRow;
  } {
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
    if (!server) throw new HttpError(404, 'Сервер не найден');
    if (server.remote_panel_id) throw new HttpError(400, 'Это нода партнёра');
    const plugin = this.getPlugin(pluginId);
    if (!plugin.installed || !plugin.enabled) throw new HttpError(400, 'Сначала установите плагин в каталоге панели');
    if (plugin.kind !== 'docker-service' || !plugin.docker) throw new HttpError(400, 'Этот плагин управляется встроенным модулем панели');
    const row = db.prepare('SELECT * FROM server_plugin_instances WHERE server_id = ? AND plugin_id = ?').get(serverId, pluginId) as ServerPluginInstanceRow | undefined;
    if (!row) throw new HttpError(400, 'Плагин не установлен на этой ноде');
    return { server, plugin, spec: this.installedManifest(plugin.id)?.docker ?? plugin.docker, row };
  }

  static async restartOnServer(serverId: number, pluginId: string): Promise<ServerPluginInstanceInfo> {
    return runPluginExclusive(pluginId, async () => {
      const { server, plugin, row } = this.dockerInstanceContext(serverId, pluginId);
      const credentials = ProvisionService.getCredentials(server);
      const sudo = SshService.sudo(credentials);

      await runExclusive(serverId, async () => {
        const res = await SshService.executeCommand(credentials, `${sudo}docker restart ${shellQuote(row.container_name)}`, { timeoutMs: 60_000 });
        if (res.code !== 0) {
          const errText = res.stderr.trim() || `код ${res.code}`;
          db.prepare("UPDATE server_plugin_instances SET status = 'error', last_error = ?, updated_at = datetime('now') WHERE server_id = ? AND plugin_id = ?").run(errText, serverId, pluginId);
          throw new HttpError(502, `Не удалось перезапустить «${plugin.name}»: ${errText}`);
        }
        db.prepare("UPDATE server_plugin_instances SET status = 'running', last_error = NULL, updated_at = datetime('now') WHERE server_id = ? AND plugin_id = ?").run(serverId, pluginId);
      });

      EventService.log('info', 'server.plugin.restarted', `На ноде «${server.name}» перезапущен плагин «${plugin.name}»`, { kind: 'server', id: serverId });
      return this.listServerPlugins(serverId).find((p) => p.plugin_id === plugin.id)!;
    });
  }

  /** docker pull + переустановка контейнера с сохранением {{secret:N}} и inputs из config_json */
  static async updateOnServer(serverId: number, pluginId: string): Promise<ServerPluginInstanceInfo> {
    return runPluginExclusive(pluginId, () => {
      this.dockerInstanceContext(serverId, pluginId);
      return this.installOnServerInternal(serverId, pluginId, undefined, true);
    });
  }

  static async logsOnServer(serverId: number, pluginId: string, tail = 100): Promise<{ logs: string }> {
    const { server, row } = this.dockerInstanceContext(serverId, pluginId);
    const safeTail = Math.min(500, Math.max(1, Number.isFinite(tail) ? Math.trunc(tail) : 100));
    const credentials = ProvisionService.getCredentials(server);
    const sudo = SshService.sudo(credentials);
    const res = await runExclusive(serverId, () => SshService.executeCommand(
      credentials,
      `${sudo}docker logs --tail ${safeTail} ${shellQuote(row.container_name)} 2>&1`,
      { timeoutMs: 30_000 },
    ));
    if (res.code !== 0) {
      const detail = `${res.stdout}\n${res.stderr}`.trim() || `код ${res.code}`;
      throw new HttpError(502, `Не удалось получить логи плагина: ${detail}`);
    }
    return { logs: res.stdout };
  }

  static async checkOnServer(serverId: number, pluginId: string): Promise<ServerPluginInstanceInfo> {
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
    if (!server) throw new HttpError(404, 'Сервер не найден');
    if (server.remote_panel_id) throw new HttpError(400, 'Это нода партнёра');

    const container = containerNameFor(pluginId);
    const credentials = ProvisionService.getCredentials(server);
    const sudo = SshService.sudo(credentials);

    await runExclusive(serverId, async () => {
      const res = await SshService.executeCommand(
        credentials,
        `${sudo}docker inspect -f '{{.State.Status}}' ${shellQuote(container)} 2>/dev/null || echo missing`,
        { timeoutMs: 20_000 },
      );
      const out = res.stdout.trim();
      const status = out === 'running' ? 'running' : out === 'missing' || !out ? 'missing' : 'stopped';
      db.prepare(`
        UPDATE server_plugin_instances SET status = ?, last_error = NULL, updated_at = datetime('now')
        WHERE server_id = ? AND plugin_id = ?
      `).run(status, serverId, pluginId);
    });

    const item = this.listServerPlugins(serverId).find((p) => p.plugin_id === pluginId);
    if (!item) throw new HttpError(404, 'Плагин не найден');
    return item;
  }

  static async removeFromServer(serverId: number, pluginId: string): Promise<void> {
    return runPluginExclusive(pluginId, async () => {
      const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
      if (!server) throw new HttpError(404, 'Сервер не найден');
      if (server.remote_panel_id) throw new HttpError(400, 'Это нода партнёра');

      const container = containerNameFor(pluginId);
      const bundled = BUNDLED_PLUGIN_SCRIPTS[pluginId];
      const installedSpec = this.installedManifest(pluginId)?.docker;
      const hostDir = bundled?.hostDir ?? (installedSpec?.script_url ? pluginHostDir(pluginId) : null);
      const credentials = ProvisionService.getCredentials(server);
      const sudo = SshService.sudo(credentials);

      await runExclusive(serverId, async () => {
        const cleanup = hostDir
          ? `${sudo}docker rm -f ${shellQuote(container)} >/dev/null 2>&1 || true; ${sudo}rm -rf ${shellQuote(hostDir)}`
          : `${sudo}docker rm -f ${shellQuote(container)} >/dev/null 2>&1 || true`;
        await SshService.executeCommand(credentials, cleanup, { timeoutMs: 30_000 });
        db.prepare('DELETE FROM server_plugin_instances WHERE server_id = ? AND plugin_id = ?').run(serverId, pluginId);
      });

      EventService.log('info', 'server.plugin.removed', `С ноды «${server.name}» удалён плагин «${pluginId}»`, { kind: 'server', id: serverId });
    });
  }
}
