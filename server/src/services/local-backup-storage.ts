import { constants } from 'node:fs';
import { access, link, lstat, mkdir, open, readdir, statfs, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { dataDir } from '../config.js';
import { panelEnv } from '../utils/env.js';
import { BACKUP_FILE_NAME_PATTERN, MAX_BACKUP_DOWNLOAD_BYTES, type BackupStorage, type RemoteBackup } from './backup-storage.js';

export class LocalBackupStorage implements BackupStorage {
  private readonly dir = panelEnv('BACKUP_DIR') || path.join(dataDir, 'archives');

  private file(name: string) {
    if (!BACKUP_FILE_NAME_PATTERN.test(name)) throw new Error('Некорректное имя архива');
    return path.join(this.dir, name);
  }

  private async prepare() {
    if (!path.isAbsolute(this.dir)) throw new Error('Укажите абсолютный путь к каталогу копий');
    // Не создаём отсутствующую точку монтирования на системном диске.
    if (!panelEnv('BACKUP_DIR')) await mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.dir)).isDirectory()) throw new Error('Каталог резервных копий недоступен');
  }

  async test() {
    await this.prepare();
    await access(this.dir, constants.R_OK | constants.W_OK);
  }

  async upload(name: string, data: Buffer) {
    const target = this.file(name);
    await this.prepare();
    const { bavail, bsize } = await statfs(this.dir);
    if (bavail * bsize < data.length + 64 * 1024 ** 2) throw new Error('Недостаточно места для копии и резерва в 64 МиБ');
    const tmp = path.join(this.dir, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(tmp, data, { mode: 0o600, flag: 'wx', flush: true });
      // Публикуем только готовый файл, не заменяя существующее имя.
      await link(tmp, target);
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  }

  async list() {
    await this.prepare();
    const files: RemoteBackup[] = [];
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile() || !BACKUP_FILE_NAME_PATTERN.test(entry.name)) continue;
      const stat = await lstat(this.file(entry.name));
      if (stat.isFile()) files.push({ id: entry.name, name: entry.name, size: stat.size, created_at: stat.mtime.toISOString() });
    }
    return files.sort((a, b) => b.name.localeCompare(a.name));
  }

  async download(id: string) {
    const file = this.file(id);
    await this.prepare();
    if (!(await lstat(file)).isFile()) throw new Error('Архив недоступен');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_BACKUP_DOWNLOAD_BYTES) throw new Error('Недопустимый размер архива');
      const data = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < stat.size) {
        const { bytesRead } = await handle.read(data, offset, stat.size - offset);
        if (!bytesRead) throw new Error('Архив изменился во время чтения');
        offset += bytesRead;
      }
      return data;
    } finally {
      await handle.close();
    }
  }

  async delete(id: string) {
    const file = this.file(id);
    await this.prepare();
    if (!(await lstat(file)).isFile()) throw new Error('Архив недоступен');
    await unlink(file);
  }
}
