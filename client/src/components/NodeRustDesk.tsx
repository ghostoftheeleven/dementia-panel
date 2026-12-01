import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, RefreshCw, Server as ServerIcon, Trash2 } from 'lucide-react';
import type { RustDeskStatus, Server } from '../types';
import { api } from '../api';
import { useFeedback } from './ui/feedback-context';

interface NodeRustDeskProps {
  server: Server;
  readOnly?: boolean;
  onChanged: () => void;
}

const STATUS_LABEL: Record<RustDeskStatus['status'], string> = {
  running: 'Работает',
  stopped: 'Остановлен',
  partial: 'Запущен не полностью',
  not_installed: 'Не установлен',
};

const STATUS_CLASS: Record<RustDeskStatus['status'], string> = {
  running: 'bg-ok-soft text-ok',
  stopped: 'bg-warn-soft text-warn',
  partial: 'bg-warn-soft text-warn',
  not_installed: 'bg-soft text-muted',
};

function relayAddress(host: string): string {
  return `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:21117`;
}

export function NodeRustDesk({ server, readOnly = false, onChanged }: NodeRustDeskProps) {
  const [state, setState] = useState<RustDeskStatus | null>(null);
  const [busy, setBusy] = useState<'refresh' | 'install' | 'remove' | null>(readOnly || server.remote_panel_id ? null : 'refresh');
  const [error, setError] = useState('');
  const target = `${server.id}:${server.host}:${readOnly}:${server.remote_panel_id ?? ''}`;
  const [lastTarget, setLastTarget] = useState(target);
  if (lastTarget !== target) {
    setLastTarget(target);
    setBusy(readOnly || server.remote_panel_id ? null : 'refresh');
    setError('');
  }
  const { confirm, toast } = useFeedback();
  const latest = useRef({ onChanged, publicKey: server.rustdesk_public_key });

  useEffect(() => {
    latest.current = { onChanged, publicKey: server.rustdesk_public_key };
  }, [onChanged, server.rustdesk_public_key]);

  const refresh = useCallback(async () => {
    setBusy('refresh');
    setError('');
    try {
      const value = await api.getRustDeskStatus(server.id);
      setState(value);
      if (value.public_key !== server.rustdesk_public_key) onChanged();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }, [onChanged, server.id, server.rustdesk_public_key]);

  useEffect(() => {
    if (readOnly || server.remote_panel_id) return;
    let active = true;
    api.getRustDeskStatus(server.id)
      .then((value) => {
        if (!active) return;
        setState(value);
        if (value.public_key !== latest.current.publicKey) latest.current.onChanged();
      })
      .catch((err: Error) => { if (active) setError(err.message); })
      .finally(() => { if (active) setBusy(null); });
    return () => { active = false; };
  }, [readOnly, server.id, server.host, server.remote_panel_id]);

  const install = async () => {
    if (state?.status === 'running' && !(await confirm({
      title: 'Перезапустить RustDesk Server?',
      message: 'Контейнеры RustDesk будут пересозданы. Подключения клиентов кратковременно прервутся; ключ сервера и настройки сохранятся.',
      confirmLabel: 'Перезапустить',
    }))) return;
    setBusy('install');
    setError('');
    try {
      setState(await api.installRustDesk(server.id));
      toast('RustDesk Server готов к подключению', 'success');
      onChanged();
    } catch (err: any) {
      setError(err.message);
      toast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!(await confirm({
      title: 'Удалить RustDesk Server?',
      message: 'Контейнеры и ключ RustDesk будут удалены с ноды. Клиенты больше не смогут подключаться. Правила фаервола, созданные панелью, тоже будут удалены.',
      danger: true,
      confirmLabel: 'Удалить',
    }))) return;
    setBusy('remove');
    setError('');
    try {
      await api.removeRustDesk(server.id);
      setState({ status: 'not_installed', hbbs: 'missing', hbbr: 'missing', id_server: server.host, relay_server: relayAddress(server.host), public_key: null });
      toast('RustDesk Server удалён', 'success');
      onChanged();
    } catch (err: any) {
      setError(err.message);
      toast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const copy = async (label: string, value: string | null) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast(`${label}: скопировано`, 'success');
    } catch {
      toast('Не удалось скопировать в буфер обмена', 'error');
    }
  };

  const publicKey = state ? state.public_key : server.rustdesk_public_key;
  const idServer = state?.id_server ?? server.host;
  const relayServer = state?.relay_server ?? relayAddress(server.host);
  const statusLabel = state ? STATUS_LABEL[state.status] : publicKey ? 'Статус не проверен' : 'Не установлен';
  const statusClass = state ? STATUS_CLASS[state.status] : publicKey ? 'bg-warn-soft text-warn' : 'bg-soft text-muted';
  const removable = state ? state.status !== 'not_installed' || Boolean(publicKey) : Boolean(publicKey);
  const connectionValues: Array<[string, string | null]> = [
    ['ID-сервер', idServer],
    ['Relay-сервер', relayServer],
    ['Публичный ключ', publicKey],
  ];

  return (
    <section className="bg-card border border-line rounded-2xl p-4 space-y-3" aria-label="RustDesk Server">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ServerIcon className="w-4 h-4 text-brand flex-shrink-0" />
          <h3 className="font-semibold text-sm text-ink">RustDesk Server</h3>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass}`}>{statusLabel}</span>
        {!readOnly && !server.remote_panel_id && (
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <button
              type="button"
              className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-line bg-soft px-3 text-xs text-ink btn-press disabled:opacity-50"
              disabled={busy !== null}
              onClick={() => void refresh()}
              aria-label="Обновить статус RustDesk"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`} />
              Обновить
            </button>
            <button
              type="button"
              className="min-h-10 inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-bold text-on-accent btn-press disabled:opacity-50"
              disabled={busy !== null}
              onClick={() => void install()}
            >
              <ServerIcon className="h-3.5 w-3.5" />
              {state?.status === 'running' ? 'Перезапустить' : state?.status === 'not_installed' || !state ? 'Установить RustDesk' : 'Восстановить'}
            </button>
            {removable && (
              <button
                type="button"
                className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-line bg-soft px-3 text-xs text-bad btn-press disabled:opacity-50"
                disabled={busy !== null}
                onClick={() => void remove()}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Удалить
              </button>
            )}
          </div>
        )}
      </div>

      {server.remote_panel_id ? (
        <p className="text-xs text-muted">Нода партнёра управляется владельцем и не имеет SSH-доступа для установки RustDesk.</p>
      ) : (
        <>
          <p className="text-xs text-muted">Отдельный сервис удалённого доступа; не зависит от AmneziaWG или VLESS.</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {connectionValues.map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-lg border border-line bg-paper px-3 py-2">
                <div className="text-xs text-faint">{label}</div>
                <div className="mt-1 flex min-w-0 items-start gap-2">
                  <code className="min-w-0 flex-1 break-all font-mono text-xs text-ink">{value || '—'}</code>
                  <button
                    type="button"
                    className="grid min-h-10 min-w-10 flex-shrink-0 place-items-center rounded-lg border border-line bg-soft text-muted hover:text-ink disabled:opacity-40"
                    disabled={!value}
                    aria-label={`Скопировать ${label}`}
                    onClick={() => void copy(label, value)}
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          {state?.relay_mismatch && (
            <p role="alert" className="rounded-lg border border-line bg-warn-soft px-3 py-2 text-xs text-warn">
              Адрес ноды изменился: контейнер hbbs настроен на{' '}
              <span className="font-mono">{state.configured_relay_server}</span>. Нажмите «Перезапустить», чтобы обновить адрес relay-сервера.
            </p>
          )}
          {error && <p role="alert" className="text-xs text-bad">{error}</p>}
          {busy && <p role="status" className="text-xs text-muted">{busy === 'refresh' ? 'Проверка RustDesk по SSH…' : busy === 'install' ? 'Установка RustDesk…' : 'Удаление RustDesk…'}</p>}
        </>
      )}
    </section>
  );
}
