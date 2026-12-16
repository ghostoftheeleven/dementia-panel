import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { panelEnv } from '../utils/env.js';
import { BACKUP_FILE_NAME_PATTERN, readBackupBody, type BackupStorage, type RemoteBackup } from './backup-storage.js';

const prefix = 'dementia-panel/';

export class S3BackupStorage implements BackupStorage {
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor() {
    const endpoint = panelEnv('S3_ENDPOINT');
    const bucket = panelEnv('S3_BUCKET');
    const accessKeyId = panelEnv('S3_ACCESS_KEY');
    const secretAccessKey = panelEnv('S3_SECRET_KEY');
    const url = endpoint && URL.parse(endpoint);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || !accessKeyId || !secretAccessKey) {
      throw new Error('Проверьте настройки S3 в окружении службы');
    }
    this.bucket = bucket;
    this.client = new S3Client({
      endpoint, region: panelEnv('S3_REGION') || 'us-east-1', credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true, maxAttempts: 2, requestHandler: { connectionTimeout: 10000, requestTimeout: 60000 },
    });
  }

  private key(id: string) {
    if (!BACKUP_FILE_NAME_PATTERN.test(id)) throw new Error('Некорректное имя архива');
    return { Bucket: this.bucket, Key: prefix + id };
  }

  private async request<T>(run: (options: { abortSignal: AbortSignal }) => Promise<T>) {
    try {
      return await run({ abortSignal: AbortSignal.timeout(90000) });
    } catch {
      throw new Error('Ошибка S3. Проверьте подключение и доступ к бакету');
    }
  }

  async test() {
    await this.request(options => this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, MaxKeys: 1 }), options));
  }

  async list() {
    const files = new Map<string, RemoteBackup>();
    const seen = new Set<string>();
    let token: string | undefined;
    do {
      const command = new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token });
      const page = await this.request(options => this.client.send(command, options));
      for (const item of page.Contents ?? []) {
        if (!item.Key?.startsWith(prefix)) continue;
        const name = item.Key.slice(prefix.length);
        if (!BACKUP_FILE_NAME_PATTERN.test(name)) continue;
        files.set(name, { id: name, name, size: item.Size ?? 0, created_at: item.LastModified?.toISOString() ?? '' });
      }
      if (!page.IsTruncated) break;
      token = page.NextContinuationToken;
      if (!token || seen.has(token)) throw new Error('Некорректная пагинация S3');
      seen.add(token);
    } while (token);
    return [...files.values()].sort((a, b) => b.name.localeCompare(a.name));
  }

  async upload(name: string, data: Buffer) {
    const command = new PutObjectCommand({ ...this.key(name), Body: data, IfNoneMatch: '*' });
    await this.request(options => this.client.send(command, options));
  }

  async download(id: string) {
    const command = new GetObjectCommand(this.key(id));
    return this.request(async options => {
      const response = await this.client.send(command, options);
      if (!response.Body) throw new Error('Пустой ответ');
      return readBackupBody(new Response(response.Body.transformToWebStream(), {
        headers: { 'content-length': String(response.ContentLength ?? 0) },
      }));
    });
  }

  async delete(id: string) {
    const command = new DeleteObjectCommand(this.key(id));
    await this.request(options => this.client.send(command, options));
  }
}
