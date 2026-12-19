import { Router } from 'express';
import { db, getSetting, setSetting, transaction } from '../db/index.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.middleware.js';
import { reauthLimiter } from '../middleware/rate-limit.js';
import { AuthService } from '../services/auth.service.js';
import { BackupService, isBackupProvider, type BackupProvider } from '../services/backup.service.js';
import { encryptSecret } from '../services/secrets.service.js';
import { asyncHandler, contentDisposition, HttpError } from '../utils/http.js';

export const backupsRouter = Router();
backupsRouter.use(requireAuth);
backupsRouter.use((req, _res, next) => {
  const revision = req.method === 'GET' ? req.query.revision : req.body?.revision;
  if (revision !== undefined) BackupService.assertCurrent(revision);
  next();
});

backupsRouter.get('/settings', (_req, res) => res.json({ settings: BackupService.settingsWithHistory() }));
backupsRouter.put('/settings', (req, res) => {
  if (BackupService.busy) throw new HttpError(409, 'Дождитесь окончания копирования или проверки');
  const body = req.body ?? {};
  if (typeof body.enabled !== 'boolean' || !isBackupProvider(body.provider)) throw new HttpError(400, 'Некорректные настройки копирования');
  const interval = Number(body.interval_hours);
  const retention = Number(body.retention);
  if (!Number.isInteger(interval) || interval < 1 || interval > 168 || !Number.isInteger(retention) || retention < 1 || retention > 100) {
    throw new HttpError(400, 'Период — 1–168 часов, хранить — 1–100 копий');
  }
  const updates: [string, string | null][] = [];
  if (body.mirror_provider !== undefined) {
    if (!isBackupProvider(body.mirror_provider) || body.mirror_provider === body.provider) {
      throw new HttpError(400, 'Выберите другое хранилище для зеркала');
    }
    updates.push(['backup_mirror_provider', body.mirror_provider]);
  } else if (body.provider !== BackupService.getSettings().provider) {
    updates.push(['backup_mirror_provider', null]);
  }
  if (body.mirror_retention !== undefined) {
    const limit = body.mirror_retention;
    if (!Number.isInteger(limit) || limit < 0 || limit > 100) throw new HttpError(400, 'Лимит зеркала — от 0 до 100 копий');
    updates.push(['backup_mirror_retention', String(limit)]);
  }
  for (const option of ['mirror', 'mirror_verify', 'gfs']) {
    if (body[option] === undefined) continue;
    if (typeof body[option] !== 'boolean') throw new HttpError(400, 'Некорректная политика хранения');
    updates.push([`backup_${option}`, body[option] ? '1' : '0']);
  }
  for (const [field, key, secret] of [
    ['yandex_username', 'backup_yandex_username', false],
    ['yandex_password', 'backup_yandex_password', true],
    ['google_client_id', 'backup_google_client_id', false],
    ['google_client_secret', 'backup_google_client_secret', true],
    ['google_refresh_token', 'backup_google_refresh_token', true],
    ['google_folder_id', 'backup_google_folder_id', false],
  ] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'string' || body[field].length > 4096) throw new HttpError(400, 'Некорректные настройки хранилища');
    updates.push([key, secret ? encryptSecret(body[field].trim() || null) : body[field].trim() || null]);
  }
  const previous = BackupService.getSettings();
  const changed = new Set<BackupProvider>();
  for (const [key, value] of updates) {
    if (getSetting(key) === value) continue;
    if (key.startsWith('backup_google_')) changed.add('google');
    if (key.startsWith('backup_yandex_')) changed.add('yandex');
  }
  transaction(() => {
    setSetting('backup_enabled', body.enabled ? '1' : '0');
    setSetting('backup_provider', body.provider);
    setSetting('backup_interval_hours', String(interval));
    setSetting('backup_retention', String(retention));
    for (const [key, value] of updates) setSetting(key, value);
    for (const provider of changed) BackupService.resetDestination(provider);
    const next = BackupService.getSettings();
    const primaryChanged = previous.provider !== next.provider || changed.has(next.provider);
    const mirrorChanged = previous.mirror !== next.mirror || previous.mirror_provider !== next.mirror_provider
      || changed.has(next.mirror_provider);
    if (primaryChanged || mirrorChanged) BackupService.invalidateList();
    if (primaryChanged || (next.mirror && mirrorChanged)) BackupService.resetSchedule();
  });
  res.json({ settings: BackupService.settingsWithHistory() });
});

backupsRouter.post('/test', asyncHandler(async (_req, res) => {
  await BackupService.testStorage();
  res.json({ success: true, message: 'Подключение к хранилищу работает' });
}));
backupsRouter.post('/run', asyncHandler(async (_req, res) => {
  const result = await BackupService.runNow();
  res.status(result.success ? 200 : 409).json(result);
}));
backupsRouter.post('/verify', asyncHandler(async (req, res) => {
  const mirror = req.body?.mirror;
  if (mirror !== undefined && typeof mirror !== 'boolean') throw new HttpError(400, 'Некорректное хранилище');
  const result = await BackupService.verifyLatest(mirror);
  res.status(result.success ? 200 : 400).json(result);
}));
backupsRouter.get('/', asyncHandler(async (_req, res) => res.json({ backups: await BackupService.listForApi() })));
backupsRouter.get('/:id/download', asyncHandler(async (req, res) => {
  const { file, data } = await BackupService.download(String(req.params.id));
  res.setHeader('content-type', 'application/octet-stream');
  res.setHeader('content-length', String(data.length));
  res.setHeader('content-disposition', contentDisposition('attachment', file.name));
  res.send(data);
}));
backupsRouter.delete('/:id', asyncHandler(async (req, res) => {
  await BackupService.delete(String(req.params.id));
  res.json({ success: true });
}));
backupsRouter.post('/recovery-key', asyncHandler(async (req: AuthenticatedRequest, res) => {
  const key = `admin:${req.user!.id}`;
  if (reauthLimiter.blockedFor(key) > 0) throw new HttpError(429, 'Слишком много неверных паролей. Повторите позже');
  const admin = db.prepare('SELECT password_hash, salt FROM admins WHERE id = ?').get(req.user!.id) as { password_hash: string; salt: string };
  if (typeof req.body?.password !== 'string' || !(await AuthService.verifyPasswordAsync(req.body.password, admin.password_hash, admin.salt))) {
    reauthLimiter.registerFailure(key);
    throw new HttpError(400, 'Неверный пароль');
  }
  reauthLimiter.reset(key);
  res.json({ recovery_key: BackupService.recoveryKey() });
}));
