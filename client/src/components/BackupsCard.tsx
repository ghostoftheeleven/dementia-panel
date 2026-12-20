import React, { useEffect, useState } from 'react';
import { CheckCircle2, CloudDownload, DatabaseBackup, KeyRound, Loader2, Play, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { BackupProvider, BackupVerification, BackupSettings, RemoteBackup } from '../types';
import { useFeedback } from './ui/feedback-context';

const input = 'w-full bg-paper border border-line rounded-xl px-3 py-2 text-sm text-ink';

const providers = { yandex: 'Яндекс Диск', google: 'Google Drive', local: 'Локальный каталог', webdav: 'WebDAV', s3: 'S3' };
const destinations = Object.keys(providers) as BackupProvider[];

const checkLabels = {
  list: 'Не удалось получить архив для проверки',
  download: 'Ошибка скачивания',
  integrity: 'Ошибка проверки целостности',
  restore: 'Ошибка пробного восстановления',
  success: 'Пробное восстановление прошло успешно',
};

function Verification({ status }: { status: BackupVerification }) {
  if (status.last_verify_error) return <p className="text-xs text-bad break-words">Проверка копии не пройдена: {status.last_verify_error}</p>;
  if (!status.last_verified_at || !status.last_verified_file) return <p className="text-xs text-muted">Успешных проверок пока нет</p>;
  return <div className="flex items-center gap-2 text-xs text-ok">
    <CheckCircle2 className="w-4 h-4 shrink-0" />
    <span className="min-w-0">Последняя проверка пройдена: <span className="font-mono break-all">{status.last_verified_file}</span> ({new Date(status.last_verified_at).toLocaleString('ru-RU')})
      {status.restore_check_ms && <> · пробное восстановление за {(status.restore_check_ms / 1000).toFixed(2)} с</>}
    </span>
  </div>;
}

export const BackupsCard: React.FC = () => {
  const { confirm } = useFeedback();
  const [savedTarget, setSavedTarget] = useState<BackupSettings | null>(null);
  const [form, setForm] = useState<BackupSettings | null>(null);
  const [secrets, setSecrets] = useState({ yandex_password: '', google_client_secret: '', google_refresh_token: '' });
  const [files, setFiles] = useState<RemoteBackup[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; warning?: boolean; text: string } | null>(null);
  const [listState, setListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [listError, setListError] = useState('');
  const listRequest = React.useRef(0);
  const [password, setPassword] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');

  const loadFiles = async (revision = savedTarget?.revision) => {
    const request = ++listRequest.current;
    setListState('loading');
    try {
      const result = await api.getBackups(revision);
      if (request !== listRequest.current) return;
      setFiles(result.backups);
      setListState('ready');
    } catch (err) {
      if (request !== listRequest.current) return;
      setListError(err instanceof Error ? err.message : 'Хранилище недоступно');
      setListState('error');
    }
  };
  useEffect(() => {
    api.getBackupSettings().then((settings) => { setSavedTarget(settings); setForm(settings); if (!['google', 'yandex'].includes(settings.provider) || settings.yandex_password_saved || settings.google_refresh_token_saved) void loadFiles(settings.revision); })
      .catch((err) => setMessage({ ok: false, text: err.message }));
  }, []);
  if (!form) return message ? <p role="alert" className="text-bad text-sm">{message.text}</p> : null;

  const action = async (fn: () => Promise<void>) => {
    setBusy(true); setMessage(null);
    try { await fn(); } catch (err: any) { setMessage({ ok: false, text: err.message }); }
    finally { setBusy(false); }
  };
  const save = () => action(async () => {
    const payload = { ...form };
    delete payload.checks;
    const saved = await api.updateBackupSettings({ ...payload, ...Object.fromEntries(Object.entries(secrets).filter(([, value]) => value)) });
    setSavedTarget(saved); setForm(saved); setSecrets({ yandex_password: '', google_client_secret: '', google_refresh_token: '' });
    setFiles([]);
    await loadFiles(saved.revision);
    setMessage({ ok: true, text: 'Настройки резервных копий сохранены' });
  });

  const targetChanged = form.mirror_provider !== savedTarget?.mirror_provider
    || form.provider !== savedTarget?.provider || !!form.mirror !== !!savedTarget?.mirror
    || form.google_folder_id !== savedTarget?.google_folder_id
    || form.google_client_id !== savedTarget?.google_client_id
    || form.yandex_username !== savedTarget?.yandex_username
    || Object.values(secrets).some(Boolean);
  const secondary = form.mirror_provider ?? (form.provider === 'google' ? 'yandex' : 'google');
  const mirrorName = providers[secondary];
  const verify = (mirror: boolean) => action(async () => {
    let outcome: { ok: boolean; text: string };
    try {
      const result = await api.verifyBackup(mirror, form.revision);
      if (!result.success) throw new Error(result.error || 'Проверка не пройдена');
      outcome = { ok: true, text: `Копия проверена (схема v${result.db_version})` };
    } catch (err) {
      outcome = { ok: false, text: err instanceof Error ? err.message : 'Проверка не пройдена' };
    }
    try {
      const { revision, last_verified_at, last_verified_file, last_verify_error, restore_check_ms, mirror_status, checks } = await api.getBackupSettings();
      if (revision !== form.revision) throw new Error('Хранилище изменилось. Перезагрузите страницу');
      setForm(current => current && { ...current, last_verified_at, last_verified_file, last_verify_error, restore_check_ms, mirror_status, checks });
      setMessage(outcome);
    } catch (err) {
      const detail = err instanceof Error ? ' — ' + err.message : '';
      setMessage({ ...outcome, warning: outcome.ok, text: `${outcome.text}. Не удалось обновить статус${detail}` });
    }
  });

  const runBackup = () => action(async () => {
    const result = await api.runBackup(form.revision);
    if (!result.success) throw new Error(result.error || 'Не удалось создать копию');
    setMessage({ ok: true, warning: !!result.error, text: result.error || 'Копия создана' });
    await Promise.all([loadFiles(), api.getBackupSettings().then(({ revision, last_run, last_error }) => {
      if (revision !== form.revision) throw new Error('Хранилище изменилось');
      setForm(current => current && { ...current, last_run, last_error });
    }).catch(() => {
      setMessage({ ok: true, warning: true, text: `${result.error || 'Копия создана'}. Не удалось обновить статус` });
    })]);
  });

  /** Удаление копии необратимо: без архива восстановить панель нечем, поэтому спрашиваем подтверждение */
  const removeFile = async (file: RemoteBackup) => {
    if (!(await confirm({
      message: `Удалить резервную копию «${file.name}» из хранилища? Действие необратимо: без неё данные панели не восстановить.`,
      danger: true,
      confirmLabel: 'Удалить',
    }))) return;
    await action(async () => {
      await api.deleteBackup(file.id);
      await loadFiles();
    });
  };

  return (
    <section className="bg-card border border-line rounded-2xl p-6 space-y-5">
      <div className="flex items-center gap-2"><DatabaseBackup className="w-5 h-5 text-warn" /><div><h3 className="text-base font-semibold text-ink">Резервные копии</h3><p className="text-xs text-muted">Зашифрованные архивы в выбранном хранилище</p></div></div>
      {message && <div role="status" className={`p-3 rounded-xl border border-line text-xs ${message.warning ? 'bg-warn-soft text-warn' : message.ok ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`}>{message.text}</div>}
      <label className="flex items-center gap-3 text-sm text-ink"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />Автоматически создавать копии</label>
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={!!form.gfs} onChange={e => setForm({ ...form, gfs: e.target.checked })} />Дополнительно хранить по одной копии за 24 часа, 7 дней, 4 недели и 12 месяцев (GFS)</label>
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={!!form.mirror} onChange={e => setForm({ ...form, mirror: e.target.checked })} />Дублировать архивы в {mirrorName}</label>
      {form.mirror && <div className="border-l border-line pl-3 space-y-3">
        <label className="block text-xs text-muted">Хранилище зеркала
          <select className={input} value={secondary} onChange={e => setForm({ ...form, mirror_provider: e.target.value as BackupProvider })}>
            {destinations.filter(id => id !== form.provider).map(id => <option key={id} value={id}>{providers[id]}</option>)}
          </select>
        </label>
        <p className="text-xs text-muted">Сначала настройте оба хранилища. Список файлов показывает основное хранилище.</p>
        <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={!!form.mirror_verify} onChange={e => setForm({ ...form, mirror_verify: e.target.checked })} />Проверять зеркало раз в неделю при автоматическом копировании</label>
        <label className="block text-xs text-muted">Хранить копий на зеркале
          <input type="number" min={0} max={100} value={form.mirror_retention ?? 0} onChange={e => setForm({ ...form, mirror_retention: Number(e.target.value) })} className={`${input} mt-1`} />
        </label>
        <p className="text-xs text-warn">{form.mirror_retention ? 'После загрузки в оба хранилища панель удалит лишние копии на зеркале. Последняя проверенная копия сохранится. Если включён GFS, его правила действуют и на зеркале.' : '0 — без ограничения. Введите от 1 до 100 для автоматической очистки.'}</p>
      </div>}
      {targetChanged && <p className="text-xs text-warn">Сохраните изменения хранилища перед проверкой и созданием копии.</p>}
      <div className="grid md:grid-cols-3 gap-3">
        <select aria-label="Хранилище" value={form.provider} onChange={e => {
          const provider = e.target.value as BackupProvider;
          setForm({ ...form, provider, mirror_provider: provider === secondary ? form.provider : secondary });
        }} className={input}>{destinations.map(id => <option key={id} value={id}>{providers[id]}</option>)}</select>
        <label className="text-xs text-muted">Период, часов<input type="number" min={1} max={168} value={form.interval_hours} onChange={(e) => setForm({ ...form, interval_hours: Number(e.target.value) })} className={`${input} mt-1`} /></label>
        <label className="text-xs text-muted">Хранить копий<input type="number" min={1} max={100} value={form.retention} onChange={(e) => setForm({ ...form, retention: Number(e.target.value) })} className={`${input} mt-1`} /></label>
      </div>
      {(form.provider === 'local' || (form.mirror && secondary === 'local')) && <p className="text-xs text-muted">Архивы сохраняются на сервере панели в data/archives или каталоге VELAFALL_BACKUP_DIR. Для защиты от потери диска используйте второе хранилище.</p>}
      {(form.provider === 'webdav' || (form.mirror && secondary === 'webdav')) && <p className="text-xs text-muted break-words">В окружении службы укажите VELAFALL_WEBDAV_URL (HTTPS), VELAFALL_WEBDAV_USER и VELAFALL_WEBDAV_PASSWORD. Перезапустите панель.</p>}
      {(form.provider === 's3' || (form.mirror && secondary === 's3')) && <p className="text-xs text-muted break-words">В окружении службы укажите VELAFALL_S3_ENDPOINT (HTTPS), VELAFALL_S3_BUCKET, VELAFALL_S3_ACCESS_KEY и VELAFALL_S3_SECRET_KEY. При необходимости задайте VELAFALL_S3_REGION. Перезапустите панель.</p>}
      {!['google', 'yandex'].includes(form.provider) ? null : form.provider === 'yandex' ? <div className="grid md:grid-cols-2 gap-3">
        <input aria-label="Логин Яндекс Диска" placeholder="Логин Яндекс Диска" value={form.yandex_username} onChange={(e) => setForm({ ...form, yandex_username: e.target.value })} className={input} />
        <input aria-label="Пароль приложения" type="password" placeholder={form.yandex_password_saved ? 'Пароль приложения сохранён' : 'Пароль приложения'} value={secrets.yandex_password} onChange={(e) => setSecrets({ ...secrets, yandex_password: e.target.value })} className={input} />
      </div> : <div className="grid md:grid-cols-2 gap-3">
        <input aria-label="Client ID Google OAuth" placeholder="Client ID Google OAuth" value={form.google_client_id} onChange={(e) => setForm({ ...form, google_client_id: e.target.value })} className={input} />
        <input aria-label="Секрет клиента OAuth" type="password" placeholder="Секрет клиента OAuth" value={secrets.google_client_secret} onChange={(e) => setSecrets({ ...secrets, google_client_secret: e.target.value })} className={input} />
        <input aria-label="Токен обновления OAuth" type="password" placeholder="Токен обновления OAuth" value={secrets.google_refresh_token} onChange={(e) => setSecrets({ ...secrets, google_refresh_token: e.target.value })} className={input} />
        <input aria-label="ID папки Google" placeholder="ID папки (необязательно)" value={form.google_folder_id} onChange={(e) => setForm({ ...form, google_folder_id: e.target.value })} className={input} />
      </div>}
      {!targetChanged && form.last_run && <p className="text-xs text-muted">Последняя загрузка · {new Date(form.last_run).toLocaleString('ru-RU')}</p>}
      <p className="text-xs text-muted">Проверка включает пробное восстановление во временный каталог. Рабочие данные остаются на месте.</p>
      {!targetChanged && form.last_error && form.last_error !== message?.text && <div className="text-xs text-bad">Последняя ошибка: {form.last_error}</div>}
      {!targetChanged && <Verification status={form} />}
      {form.mirror && !targetChanged && <div className="border-l border-line pl-3 space-y-2">
        <p className="text-sm text-ink">Зеркало · {mirrorName}</p>
        <Verification status={form.mirror_status ?? {}} />
        <button disabled={busy} onClick={() => verify(true)} className="min-h-10 px-4 rounded-lg btn-press bg-paper text-ink text-sm">Проверить копию на зеркале</button>
      </div>}
      <div className="flex flex-wrap justify-end gap-2">
        <button disabled={busy || targetChanged} onClick={() => action(async () => { const result = await api.testBackups(form.revision); setMessage({ ok: result.success, text: result.message }); })} className="px-4 py-2 rounded-lg btn-press bg-paper text-ink text-sm">Проверить подключение</button>
        <button disabled={busy || targetChanged} onClick={() => verify(false)} className="flex items-center gap-2 px-4 py-2 rounded-lg btn-press bg-paper text-ink text-sm"><ShieldCheck className="w-4 h-4" />Проверить копию</button>
        <button disabled={busy || targetChanged} onClick={runBackup} className="flex items-center gap-2 px-4 py-2 rounded-lg btn-press bg-paper text-ink text-sm"><Play className="w-4 h-4" />Создать сейчас</button>
        <button disabled={busy} onClick={save} className="flex items-center gap-2 px-4 py-2 rounded-lg btn-press bg-brand text-on-accent text-sm font-bold">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}Сохранить</button>
      </div>

      {form.checks && <details className="border-t border-line pt-3">
        <summary className="cursor-pointer py-2 text-sm text-ink">История проверок и пробных восстановлений</summary>
        {destinations.map(provider => {
          const rows = form.checks?.[provider] ?? [];
          if (!rows.length) return null;
          return <div key={provider} className="mt-3">
            <h4 className="text-sm font-medium">{providers[provider]}</h4>
            <ol className="divide-y divide-line">
              {rows.map((row, i) => <li key={`${row.at}-${i}`} className="py-2 space-y-1 text-xs">
                <div className="flex flex-wrap justify-between gap-1">
                  <span className={row.result === 'success' ? 'text-ok' : 'text-bad'}>{checkLabels[row.result]}</span>
                  <span className="font-mono text-muted">{new Date(row.at).toLocaleString('ru-RU')} · {(row.duration_ms / 1000).toFixed(2)} с</span>
                </div>
                {row.file && <p className="font-mono text-muted break-all">{row.file}</p>}
              </li>)}
            </ol>
          </div>;
        })}
        {!destinations.some(id => form.checks?.[id]?.length) && <p className="text-xs text-muted">Проверок пока нет</p>}
      </details>}

      <div className="border-t border-line pt-4 space-y-2">
        {savedTarget && <p className="text-xs text-muted break-all">Сохранённое хранилище · {providers[savedTarget.provider]}
          {savedTarget.provider === 'google' && savedTarget.google_folder_id && ` · ${savedTarget.google_folder_id}`}
          {savedTarget.provider === 'yandex' && savedTarget.yandex_username && ` · ${savedTarget.yandex_username}`}
        </p>}
        <div className="flex items-center justify-between"><h4 className="text-sm font-semibold text-ink">Сохранённые копии</h4><button onClick={() => void loadFiles()} className="text-xs text-muted hover:text-ink">Обновить</button></div>
        {listState === 'loading' && <p role="status" className="text-xs text-muted">Загрузка списка…</p>}
        {listState === 'error' && <p role="alert" className="text-xs text-bad">Не удалось обновить список: {listError}</p>}
        {files.some(file => file.legacy) && <p className="text-xs text-muted">Старые архивы без идентификатора панели доступны только для скачивания.</p>}
        {files.map((file) => (
          <div key={file.id} className="flex items-center gap-3 bg-paper rounded-xl px-3 py-2 text-xs">
            <span className="flex-1 truncate text-ink">{file.name}</span>
            <span className="text-muted">{Math.ceil(file.size / 1024)} КБ</span>
            <button disabled={busy || targetChanged} title="Скачать" aria-label={`Скачать копию ${file.name}`} onClick={() => action(() => api.downloadBackup(file.id, file.name))} className="p-1.5 rounded-lg text-info hover:bg-soft transition">
              <CloudDownload className="w-4 h-4" />
            </button>
            {!file.legacy && <button disabled={busy || targetChanged} title="Удалить" aria-label={`Удалить копию ${file.name}`} onClick={() => void removeFile(file)} className="p-1.5 rounded-lg text-bad hover:bg-bad-soft transition">
              <Trash2 className="w-4 h-4" />
            </button>}
          </div>
        ))}
        {listState === 'idle' && <p className="text-xs text-faint">Список появится после подключения хранилища.</p>}
        {listState === 'ready' && !files.length && <p className="text-xs text-muted">Копий в хранилище нет.</p>}
      </div>

      <div className="border-t border-line pt-4 space-y-3">
        <p className="text-xs text-muted">Ключ восстановления нужен вместе с файлом копии. Сохраните его отдельно: без него расшифровать архив невозможно.</p>
        {recoveryKey ? <textarea readOnly value={recoveryKey} aria-label="Ключ восстановления" className={`${input} h-20 font-mono`} /> : <div className="flex flex-col sm:flex-row gap-2"><input type="password" aria-label="Пароль администратора для получения ключа" placeholder="Пароль администратора" value={password} onChange={(e) => setPassword(e.target.value)} className={input} /><button disabled={!password} onClick={() => action(async () => { setRecoveryKey((await api.getBackupRecoveryKey(password)).recovery_key); setPassword(''); })} className="flex shrink-0 justify-center min-h-10 items-center gap-2 px-4 rounded-lg btn-press bg-soft text-ink text-sm"><KeyRound className="w-4 h-4" />Показать ключ</button></div>}
      </div>
    </section>
  );
};
