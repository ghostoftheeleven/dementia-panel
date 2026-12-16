import { panelEnv } from '../utils/env.js';
import { readBodyLimited, readJsonLimited, readTextLimited } from '../utils/http.js';

/** Верхний предел скачиваемой из облака копии: ответ хранилища — внешние данные и не должен заполнить память панели */
export const MAX_BACKUP_DOWNLOAD_BYTES = 1024 * 1024 * 1024;

export function readBackupBody(response: Response, maxBytes = MAX_BACKUP_DOWNLOAD_BYTES): Promise<Buffer> {
  return readBodyLimited(response, maxBytes, 'Архив резервной копии');
}

export const BACKUP_FILE_NAME_PATTERN = /^dementia-(?:([a-f0-9]{32})-)?\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z\.dpm$/;
const GOOGLE_DRIVE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const GOOGLE_DRIVE_SHORTCUT_MIME_TYPE = 'application/vnd.google-apps.shortcut';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface RemoteBackup {
  legacy?: boolean;
  id: string;
  name: string;
  created_at: string;
  size: number;
}

export interface BackupStorage {
  test(): Promise<void>;
  upload(name: string, data: Buffer): Promise<void>;
  list(): Promise<RemoteBackup[]>;
  download(id: string): Promise<Buffer>;
  delete(id: string): Promise<void>;
}

const TIMEOUT = 30000;
async function checked(response: Response, expected: number[]): Promise<Response> {
  if (!expected.includes(response.status)) throw new Error(`Хранилище вернуло HTTP ${response.status}`);
  return response;
}
const segment = (value: string) => encodeURIComponent(value);

export interface YandexSettings { username: string; password: string }
class DavStorage implements BackupStorage {
  constructor(private base: string, private settings: YandexSettings, private maxDownloadBytes = MAX_BACKUP_DOWNLOAD_BYTES) {}
  private request(path: string, method: string, body?: Buffer): Promise<Response> {
    return fetch(this.base + path, {
      redirect: 'error',
      method,
      headers: { ...(method === 'PROPFIND' ? { Depth: '1' } : {}), Authorization: `Basic ${Buffer.from(`${this.settings.username}:${this.settings.password}`).toString('base64')}` },
      body,
      signal: AbortSignal.timeout(TIMEOUT),
    });
  }
  async test(): Promise<void> {
    await checked(await this.request('', 'MKCOL'), [201, 405]);
  }
  async upload(name: string, data: Buffer): Promise<void> {
    this.validateId(name);
    await this.test();
    await checked(await this.request(segment(name), 'PUT', data), [201, 202, 204]);
  }
  async list(): Promise<RemoteBackup[]> {
    const response = await checked(await this.request('', 'PROPFIND'), [207]);
    const xml = await readTextLimited(response, 4 * 1024 * 1024, 'Список резервных копий WebDAV');
    return [...xml.matchAll(/<(?:\w+:)?response>([\s\S]*?)<\/(?:\w+:)?response>/g)].flatMap((match) => {
      if (/<(?:\w+:)?collection(?:\s[^>]*)?(?:\/>|>)/.test(match[1])) return [];
      const href = /<(?:\w+:)?href>([^<]+)/.exec(match[1])?.[1];
      const url = href && URL.parse(href, this.base);
      if (!url || url.origin !== new URL(this.base).origin || url.search || url.hash) return [];
      let name: string;
      try {
        const path = decodeURIComponent(url.pathname);
        const dir = decodeURIComponent(new URL(this.base).pathname);
        if (!path.startsWith(dir)) return [];
        name = path.slice(dir.length);
      } catch { return []; }
      if (!BACKUP_FILE_NAME_PATTERN.test(name)) return [];
      const modified = /<(?:\w+:)?getlastmodified>([^<]+)/.exec(match[1])?.[1];
      const size = Number(/<(?:\w+:)?getcontentlength>(\d+)/.exec(match[1])?.[1] ?? 0);
      return [{ id: name, name, created_at: modified && !Number.isNaN(Date.parse(modified)) ? new Date(modified).toISOString() : '', size }];
    });
  }
  async download(id: string): Promise<Buffer> {
    this.validateId(id);
    const response = await checked(await this.request(segment(id), 'GET'), [200]);
    return readBackupBody(response, this.maxDownloadBytes);
  }
  async delete(id: string): Promise<void> {
    this.validateId(id);
    await checked(await this.request(segment(id), 'DELETE'), [200, 202, 204, 404]);
  }
  private validateId(id: string): void {
    if (!BACKUP_FILE_NAME_PATTERN.test(id)) throw new Error('Некорректный идентификатор копии');
  }
}

export class YandexDiskStorage extends DavStorage {
  constructor(settings: YandexSettings, maxDownloadBytes = MAX_BACKUP_DOWNLOAD_BYTES) {
    super('https://webdav.yandex.ru/dementia-panel/', settings, maxDownloadBytes);
  }
}

export class WebDavStorage extends DavStorage {
  constructor() {
    const url = URL.parse(panelEnv('WEBDAV_URL') ?? '');
    const username = panelEnv('WEBDAV_USER');
    const password = panelEnv('WEBDAV_PASSWORD');
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !username || !password) {
      throw new Error('Проверьте настройки WebDAV в окружении службы');
    }
    super(url.href.replace(/\/*$/, '/') + 'dementia-panel/', { username, password });
  }
}

export interface GoogleSettings { client_id: string; client_secret: string; refresh_token: string; folder_id?: string }
export class GoogleDriveStorage implements BackupStorage {
  private accessToken: { value: string; expires: number } | null = null;
  constructor(private settings: GoogleSettings, private maxDownloadBytes = MAX_BACKUP_DOWNLOAD_BYTES) {}
  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expires > Date.now() + 60000) return this.accessToken.value;
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.settings.client_id, client_secret: this.settings.client_secret, refresh_token: this.settings.refresh_token, grant_type: 'refresh_token' }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    await checked(response, [200]);
    const data = await readJsonLimited<{ access_token?: unknown; expires_in?: unknown }>(response, 1024 * 1024, 'Ответ Google OAuth');
    if (typeof data.access_token !== 'string' || data.access_token.length > 4096) throw new Error('Google не выдал токен доступа');
    this.accessToken = { value: data.access_token, expires: Date.now() + Math.min(Math.max(Number(data.expires_in) || 3600, 60), 3600) * 1000 };
    return this.accessToken.value;
  }
  private async request(url: string, options: RequestInit = {}): Promise<Response> {
    return fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(TIMEOUT) });
  }
  private folder(): string {
    const id = this.settings.folder_id || 'root';
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new Error('Некорректный ID папки Google Drive');
    return id;
  }
  async test(): Promise<void> { await this.list(); }
  async upload(name: string, data: Buffer): Promise<void> {
    const boundary = `dementia-${Date.now()}`;
    const metadata = JSON.stringify({ name, parents: [this.folder()] });
    const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const body = Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--`)]);
    await checked(await this.request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body }), [200]);
  }
  async list(): Promise<RemoteBackup[]> {
    const backups: RemoteBackup[] = [];
    const seenIds = new Set<string>();
    const seenPageTokens = new Set<string>();
    let pageToken: string | null = null;
    do {
      const params = new URLSearchParams({
        q: `'${this.folder()}' in parents and trashed=false and name contains 'dementia-' and mimeType != '${GOOGLE_DRIVE_FOLDER_MIME_TYPE}' and mimeType != '${GOOGLE_DRIVE_SHORTCUT_MIME_TYPE}'`,
        fields: 'nextPageToken,files(id,name,createdTime,size,mimeType)',
        orderBy: 'createdTime desc',
        pageSize: '100',
        spaces: 'drive',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const response = await checked(await this.request(`https://www.googleapis.com/drive/v3/files?${params}`), [200]);
      const data = await readJsonLimited<{ files?: unknown; nextPageToken?: unknown }>(response, 4 * 1024 * 1024, 'Ответ Google Drive');
      if (!Array.isArray(data.files)) throw new Error('Некорректный ответ Google Drive');
      const files: unknown[] = data.files;
      for (const item of files) {
        if (!isObject(item)) continue;
        if (typeof item.id !== 'string' || !/^[\w-]{1,200}$/.test(item.id) || typeof item.name !== 'string' || !BACKUP_FILE_NAME_PATTERN.test(item.name) || typeof item.mimeType !== 'string' || item.mimeType === GOOGLE_DRIVE_FOLDER_MIME_TYPE || item.mimeType === GOOGLE_DRIVE_SHORTCUT_MIME_TYPE || seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        backups.push({ id: item.id, name: item.name.slice(0, 200), created_at: typeof item.createdTime === 'string' && !Number.isNaN(Date.parse(item.createdTime)) ? new Date(item.createdTime).toISOString() : '', size: Math.max(0, Number(item.size) || 0) });
      }
      if (data.nextPageToken === undefined || data.nextPageToken === null || data.nextPageToken === '') return backups;
      if (typeof data.nextPageToken !== 'string' || data.nextPageToken.length > 4096) throw new Error('Некорректный ответ Google Drive');
      if (seenPageTokens.has(data.nextPageToken)) throw new Error('Google Drive вернул повторный токен страницы');
      seenPageTokens.add(data.nextPageToken);
      pageToken = data.nextPageToken;
    } while (pageToken);
    return backups;
  }
  async download(id: string): Promise<Buffer> {
    this.validateId(id);
    const response = await checked(await this.request(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`), [200]);
    return readBackupBody(response, this.maxDownloadBytes);
  }
  async delete(id: string): Promise<void> {
    this.validateId(id);
    await checked(await this.request(`https://www.googleapis.com/drive/v3/files/${id}`, { method: 'DELETE' }), [204, 404]);
  }
  private validateId(id: string): void {
    if (!/^[\w-]{1,200}$/.test(id)) throw new Error('Некорректный идентификатор копии');
  }
}
