import { useEffect, useState } from 'react';
import { RadioTower } from 'lucide-react';
import { hostsApi, type AgentConversion } from '../api/hosts';
import type { Server } from '../types';
import { Button, Field } from './ui/Controls';
import { useFeedback } from './ui/feedback-context';
import { ModalShell } from './ui/Modal';

type StartResult = AgentConversion | { state: 'unknown'; message: string };
type Props = { server: Server; onChanged: () => void; disabled?: boolean; quick?: boolean };

export function ConvertToAgent({ server, onChanged, disabled, quick }: Props) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<Promise<StartResult>>();
  function connect() {
    // Start only from a user click. Reopening a running job must never reinstall the agent.
    if (quick && window.location.protocol === 'https:') {
      setStart(hostsApi.conversion(server.id).then(current =>
        current.state === 'idle' || current.state === 'failed'
          ? hostsApi.convert(server.id, window.location.origin) : current
      ).catch(error => ({ state: 'unknown' as const, message: error instanceof Error ? error.message : 'Проверьте связь с панелью' })));
    }
    setOpen(true);
  }
  if (server.remote_panel_id !== null || server.status === 'installing' || server.installing ||
      (server.agent_managed && !open) || (!server.has_ssh_key && !server.has_ssh_password)) return null;

  return <>
    <button type="button" disabled={disabled} onClick={connect}
      title={quick ? 'Установить агент с правами root через сохранённый SSH и подключить к этой панели' : undefined}
      className="flex items-center gap-1.5 min-h-10 px-3 py-2 text-xs font-medium text-brand bg-brand-soft rounded-lg hover:underline disabled:opacity-50">
      <RadioTower size={15} /> Перевести на агент
    </button>
    {open && <ConversionDialog key={server.id} start={start} server={server} onChanged={onChanged} onClose={() => setOpen(false)} />}
  </>;
}

function ConversionDialog({ server, onChanged, onClose, start }: Props & { start?: Promise<StartResult>; onClose: () => void }) {
  const { toast } = useFeedback();
  const [url, setUrl] = useState(window.location.origin);
  const [state, setState] = useState<AgentConversion['state'] | 'checking' | 'starting' | 'unknown'>(start ? 'starting' : 'checking');
  const [message, setMessage] = useState('');
  const secure = window.location.protocol === 'https:';
  const busy = state === 'starting' || state === 'running' || state === 'checking' || state === 'succeeded';
  const id = server.id;

  function failed(e: unknown) {
    setState('unknown');
    setMessage(e instanceof Error ? e.message : 'Не удалось проверить состояние установки');
  }

  useEffect(() => {
    if (!start) return;
    let cancelled = false;
    void start.then(result => {
      if (!cancelled) {
        setMessage(result.message);
        setState(result.state);
      }
    });
    return () => { cancelled = true; };
  }, [start]);

  useEffect(() => {
    if (!secure || (state !== 'checking' && state !== 'running')) return;
    let cancelled = false;
    let timer: number;
    async function check() {
      try {
        const response = await hostsApi.conversion(id);
        if (cancelled) return;
        setState(response.state);
        setMessage(state === 'running' && response.state === 'idle'
          ? 'Статус установки сброшен. Проверьте сервер перед повтором.' : response.message);
        if (state === 'running' && response.state === 'running') timer = window.setTimeout(check, 2000);
      } catch (e) {
        if (!cancelled) failed(e);
      }
    }
    void check();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [id, secure, state]);

  useEffect(() => {
    if (state === 'succeeded') {
      toast(message || 'Сервер переведён на агент', 'success');
      onClose();
      onChanged();
    }
  }, [state, message, toast, onClose, onChanged]);

  async function submit() {
    if (busy || !secure) return;
    if (state === 'unknown') {
      setMessage('');
      setState('checking');
      return;
    }
    setState('starting');
    setMessage('');
    try {
      const response = await hostsApi.convert(id, url.trim());
      setState(response.state);
      setMessage(response.message);
    } catch (e) {
      failed(e);
    }
  }

  return <ModalShell label="Перевести на агент" onClose={onClose}>
    <form className="bg-card border border-line rounded-2xl p-5 space-y-4 w-full max-w-lg text-sm text-ink max-h-[90vh] overflow-y-auto"
      onSubmit={e => { e.preventDefault(); void submit(); }}>
      <h2 className="font-semibold text-lg">Перевести на агент</h2>
      <p className="break-all font-medium">{server.name} · {server.host}</p>
      <p>Панель подключится по SSH и установит агент со службой управления от root. Для установленного VPN она также подключит исполнитель плагина. Доступ по SSH сохранится.</p>
      {secure ? <>
        <Field label="HTTPS-адрес панели для сервера" type="url" required pattern="https://.+" value={url}
          disabled={busy} onChange={event => setUrl(event.target.value)} />
        <p className="text-xs text-muted">Укажите доступный с ноды адрес этой панели без пути. Требуется доверенный сертификат.</p>
        {busy && <p role="status">{message || (state === 'checking' ? 'Проверяем состояние…' : 'Подключаем агент…')}</p>}
        {!busy && message && <p role="alert" className="text-bad break-words">{message}</p>}
      </> : <p role="alert">Откройте панель по HTTPS для установки агента.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{state === 'running' || state === 'starting' ? 'Свернуть' : 'Закрыть'}</Button>
        {secure && <Button tone="primary" type="submit" disabled={busy}>{state === 'unknown' ? 'Проверить состояние' : 'Установить агент'}</Button>}
      </div>
    </form>
  </ModalShell>;
}
