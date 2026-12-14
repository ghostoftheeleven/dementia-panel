import { hasActivity } from './activity.js';
import { hasQueuedOperations } from './provision-queue.js';
import crypto from 'node:crypto';
import { db, getSetting, setSetting } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import { deriveMigrationKeys, generateMigrationCode, signMigrationRequest } from '../utils/migration-archive.js';
import { decryptSecret, encryptSecret } from './secrets.service.js';
import { PanelArchiveService } from './panel-archive.service.js';

/**
 * Перенос панели на другой сервер — сторона прежней (отдающей) панели.
 *
 *   idle      — обычная работа
 *   prepared  — выдан код переноса (час): архив ещё не забирали
 *   exporting — архив забрали: изменения в панели блокируются (иначе они потеряются), фоновые задачи на паузе;
 *               состояние снимается завершением переноса, отменой или само через EXPORT_LOCK_MS
 *   migrated  — новая панель запущена: эта панель заморожена, ссылки подписок перенаправляются на новый адрес
 *
 * В settings хранится только производное от кода: ключ шифрования архива (зашифрован мастер-ключом) и SHA-256
 * доказательства знания кода. Сам код показывается администратору один раз.
 */

export type MigrationState = 'idle' | 'prepared' | 'exporting' | 'migrated';

/** Сколько действует выданный код, пока архив не забрали */
export const PREPARED_TTL_MS = 60 * 60 * 1000;
/** Сколько после выдачи архива панель ждёт завершения переноса, прежде чем снять блокировку изменений */
export const EXPORT_LOCK_MS = 2 * 60 * 60 * 1000;

const KEYS = [
  'migration_state',
  'migration_key',
  'migration_sign_key',
  'migration_auth_hash',
  'migration_expires_at',
  'migration_exported_at',
  'migration_migrated_at',
  'migration_new_url',
] as const;

function clearMigrationSettings(): void {
  for (const key of KEYS) setSetting(key, null);
}

export interface MigrationStatus {
  state: MigrationState;
  /** До какого момента действует код (prepared) или блокировка изменений (exporting) */
  expiresAt: string | null;
  exportedAt: string | null;
  migratedAt: string | null;
  newUrl: string | null;
}

export class MigrationService {
  private static draining = false;

  static isDraining(): boolean {
    return this.draining;
  }

  static async exportWhenIdle(timeoutMs = 30_000): Promise<Buffer> {
    if (this.draining) throw new HttpError(409, 'Подготовка снимка уже запущена');
    const key = getSetting('migration_key');
    if (!key) throw new HttpError(409, 'Перенос не подготовлен');
    this.draining = true;
    try {
      const deadline = Date.now() + timeoutMs;
      while (hasActivity() || hasQueuedOperations()) {
        if (Date.now() >= deadline) throw new HttpError(409, 'Операции панели ещё выполняются. Повторите перенос позже');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (key !== getSetting('migration_key')) throw new HttpError(409, 'Код переноса изменился');
      return this.buildArchive();
    } finally {
      this.draining = false;
    }
  }

  /** Текущее состояние; просроченные prepared/exporting сбрасываются в idle */
  static getState(): MigrationState {
    const state = getSetting('migration_state');
    if (state === 'migrated') return 'migrated';
    if (state === 'prepared' || state === 'exporting') {
      const expires = new Date(getSetting('migration_expires_at') ?? 0).getTime();
      if (!(expires > Date.now())) {
        clearMigrationSettings();
        return 'idle';
      }
      return state;
    }
    return 'idle';
  }

  static getStatus(): MigrationStatus {
    const state = this.getState();
    return {
      state,
      expiresAt: state === 'prepared' || state === 'exporting' ? getSetting('migration_expires_at') : null,
      exportedAt: getSetting('migration_exported_at'),
      migratedAt: getSetting('migration_migrated_at'),
      newUrl: getSetting('migration_new_url'),
    };
  }

  /** Фоновые задачи (опрос нод, партнёры, продление сертификата) не должны работать, пока ноды переходят к другой панели */
  static isBackgroundPaused(): boolean {
    const state = this.getState();
    return this.draining || state === 'exporting' || state === 'migrated';
  }

  /** Выдаёт код переноса. Предыдущий код и неотданный архив аннулируются */
  static prepare(): { code: string; expiresAt: string } {
    const state = this.getState();
    if (state === 'migrated') throw new HttpError(409, 'Эта панель уже перенесена на другой сервер');
    if (state === 'exporting') throw new HttpError(409, 'Архив уже передан на новый сервер: завершите или отмените текущий перенос');

    const code = generateMigrationCode();
    const { encKey, signKey } = deriveMigrationKeys(code);
    const expiresAt = new Date(Date.now() + PREPARED_TTL_MS).toISOString();
    setSetting('migration_state', 'prepared');
    setSetting('migration_key', encryptSecret(encKey.toString('base64')));
    setSetting('migration_sign_key', encryptSecret(signKey.toString('base64')));
    setSetting('migration_expires_at', expiresAt);
    setSetting('migration_exported_at', null);
    return { code, expiresAt };
  }

  /** Отмена переноса (или снятие блокировки после неудачи); замороженную панель возвращает к работе */
  static cancel(): void {
    clearMigrationSettings();
  }

  /** Окно действия метки времени подписи (защита от перехвата и повторного использования запроса) */
  static readonly SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

  /** nonce уже использованных подписей: перехваченный запрос нельзя повторить */
  private static usedNonces = new Map<string, number>();

  /**
   * Проверяет HMAC-SHA256 подпись запроса новой панели. Подпись покрывает метод, путь, метку времени,
   * nonce и sha256 тела, поэтому перехваченный запрос нельзя ни повторить (nonce одноразовый, время ограничено),
   * ни изменить (например подменить newUrl в /finish).
   */
  static verifySignature(method: string, path: string, timestamp: string, nonce: string, bodySha256: string, signature: string): boolean {
    const state = this.getState();
    if (state !== 'prepared' && state !== 'exporting') return false;
    if (!/^\d{10,16}$/.test(timestamp) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(signature)) return false;
    const now = Date.now();
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(now - ts) > this.SIGNATURE_WINDOW_MS) return false;

    // чистим устаревшие nonce за пределами окна подписи
    for (const [key, at] of this.usedNonces) {
      if (now - at > this.SIGNATURE_WINDOW_MS) this.usedNonces.delete(key);
    }
    if (this.usedNonces.has(nonce)) return false;

    const signKeyB64 = decryptSecret(getSetting('migration_sign_key'));
    const signKey = signKeyB64 ? Buffer.from(signKeyB64, 'base64') : null;
    if (!signKey || signKey.length !== 32) return false;
    const expected = signMigrationRequest(signKey, method, path, timestamp, nonce, bodySha256);
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(signature, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    this.usedNonces.set(nonce, now);
    return true;
  }

  /**
   * Собирает свежий архив. С этого момента панель в состоянии exporting: изменения, сделанные после снимка, на новый сервер
   * не попали бы, поэтому API их не принимает.
   */
  static buildArchive(): Buffer {
    const state = this.getState();
    if (state !== 'prepared' && state !== 'exporting') {
      throw new HttpError(409, 'Перенос не подготовлен: сначала получите код переноса');
    }
    const key = Buffer.from(decryptSecret(getSetting('migration_key')) ?? '', 'base64');
    if (key.length !== 32) throw new HttpError(500, 'Ключ переноса повреждён: подготовьте перенос заново');

    const sealed = PanelArchiveService.create(key);

    setSetting('migration_state', 'exporting');
    setSetting('migration_exported_at', new Date().toISOString());
    setSetting('migration_expires_at', new Date(Date.now() + EXPORT_LOCK_MS).toISOString());
    return sealed;
  }

  /** Новая панель запущена: прежняя замораживается, а её ссылки подписок перенаправляются на новый адрес */
  static finish(newUrl: string | null): void {
    if (this.getState() !== 'exporting') throw new HttpError(409, 'Архив переноса не передавался на новый сервер');

    let origin: string | null = null;
    if (newUrl) {
      try {
        const url = new URL(newUrl);
        if (url.protocol === 'http:' || url.protocol === 'https:') origin = url.origin;
      } catch {
        // некорректный адрес — перенаправления не будет
      }
    }
    setSetting('migration_state', 'migrated');
    setSetting('migration_migrated_at', new Date().toISOString());
    setSetting('migration_new_url', origin);
    setSetting('migration_key', null);
    setSetting('migration_sign_key', null);
    setSetting('migration_auth_hash', null);
    setSetting('migration_expires_at', null);
    db.exec('DELETE FROM sessions');
  }
}
