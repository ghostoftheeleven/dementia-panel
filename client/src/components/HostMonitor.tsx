import { useEffect, useState } from 'react';
import { Activity, ChevronDown, RefreshCw, X } from 'lucide-react';
import { hostsApi, type AgentInvitation, type MonitoredHost } from '../api/hosts';
import type { Server } from '../types';
import { formatBytes } from '../utils';
import { Button, Field, IconButton, StatusBadge } from './ui/Controls';
import { useFeedback } from './ui/feedback-context';
import { AgentCommand } from './AgentCommand';
import { AgentManagementPanel } from './AgentManagementPanel';
import { ModalShell } from './ui/Modal';

export function InviteAgent({ onClose, onDone = onClose }: { onClose: () => void; onDone?: () => void }) {
  const [name, setName] = useState('');
  const [plugins, setPlugins] = useState(true);
  const [platform, setPlatform] = useState<'linux' | 'windows'>('linux');
  const [url, setUrl] = useState(window.location.origin);
  const [invitation, setInvitation] = useState<AgentInvitation>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!invitation) return;
    const timeout = window.setTimeout(() => {
      setInvitation(undefined);
      setError('Срок действия приглашения истёк. Если сервер ещё не подключён, создайте новое.');
    }, Date.parse(invitation.expiresAt) - Date.now());
    return () => clearTimeout(timeout);
  }, [invitation]);

  async function invite() {
    setPending(true);
    setError('');
    try {
      setInvitation(await hostsApi.invite(name.trim(), url.trim(), platform, plugins));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось создать приглашение');
    } finally {
      setPending(false);
    }
  }

  return <ModalShell label="Добавить сервер" onClose={onClose}>
    <div className="w-full max-w-xl max-h-[90dvh] overflow-y-auto rounded-2xl bg-card border border-line p-5 space-y-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Добавить сервер</h2>
        <IconButton aria-label="Закрыть" onClick={onClose}><X size={18} /></IconButton>
      </div>
      {invitation ? <>
        <p className="text-muted">{platform === 'windows' ? 'Выполните команду в PowerShell от имени администратора Windows.' : 'Выполните команду на целевом сервере Linux в Bash, Fish или Zsh. Для установки нужен Bash.'} Когда установщик запросит токен, вставьте его отдельно.</p>
        <AgentCommand label="Команда установки" value={invitation.command} />
        <AgentCommand label="Одноразовый токен" value={invitation.token} />
        <p className="text-warn">Токен виден только в этом окне и действует до {new Date(invitation.expiresAt).toLocaleString('ru-RU')}.</p>
        <p className="text-muted">После регистрации сервер появится в разделе «Мониторинг серверов».</p>
        <Button tone="primary" onClick={onDone}>Готово</Button>
      </> : window.location.protocol !== 'https:' ? (
        <p className="text-warn">Для выдачи одноразового токена откройте панель по HTTPS.</p>
      ) : <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void invite(); }}>
        <label className="block">Операционная система
          <select className="control-field block w-full mt-1" disabled={pending} value={platform}
            onChange={e => setPlatform(e.target.value === 'windows' ? 'windows' : 'linux')}>
            <option value="linux">Linux</option>
            <option value="windows">Windows</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={plugins} disabled={pending} onChange={event => setPlugins(event.target.checked)} />
          {platform === 'windows' ? 'Поддержка Sirena' : 'Управление плагинами из панели'}
        </label>
        <p className="text-muted">{!plugins ? 'Только мониторинг системных метрик по HTTPS.' : platform === 'windows'
          ? 'Windows x64 и ARM64. Служба получит доступ к журналам событий и заданиям Defender. Мониторинг и запуск проверок доступны в Sirena.'
          : 'Одна установка для всех официальных плагинов. Панель сможет устанавливать и обновлять их с правами root без SSH, включая установку Docker при необходимости. Нужны systemd, Python 3 и доступ к raw.githubusercontent.com.'}</p>
        <p className="text-xs text-muted">Установка также разрешает обновление агента из панели. Агент получает проверенную сборку из официального релиза GitHub.</p>
        <Field label="Название сервера" maxLength={100} required value={name} onChange={(e) => setName(e.target.value)} />
        <Field label="Адрес панели" type="url" required pattern="https://.+" value={url} onChange={(e) => setUrl(e.target.value)} />
        <p className="text-xs text-muted">Укажите доступный с сервера HTTPS-адрес панели с доверенным сертификатом, без пути и параметров.</p>
        {error && <p role="alert" className="text-bad">{error}</p>}
        <Button type="submit" tone="primary" disabled={pending || !name.trim()}>{pending ? 'Готовим скрипт…' : 'Получить скрипт установки'}</Button>
      </form>}
    </div>
  </ModalShell>;
}

type InventoryServer = Pick<Server, 'id' | 'name' | 'host' | 'remote_panel_id'>;

function HostRow({ host, refresh, available, names }: {
  host: MonitoredHost;
  refresh: () => void;
  available: InventoryServer[];
  names: Map<number, string>;
}) {
  const { confirm, toast } = useFeedback();
  const [pending, setPending] = useState(false);
  const [sshSelection, setSshSelection] = useState('');
  const sshUpgrade = host.kind === 'agent' ? host.sshUpgrade : undefined;
  const busy = pending || sshUpgrade?.state === 'running';
  const sshIds = host.kind === 'agent' ? sshUpgrade?.serverIds.filter(id => host.serverIds.includes(id)) ?? [] : [];
  const sshId = sshIds.length === 1 ? sshIds[0] : sshIds.find(id => id === Number(sshSelection));
  const [upgrade, setUpgrade] = useState('');
  const [panelUrl,setPanelUrl] = useState(window.location.origin);
  const update = host.kind === 'agent' ? host.update : undefined;
  const updating = update?.state === 'queued' || update?.state === 'running';
  const [selected, setSelected] = useState('');
  const m = host.metrics;
  const windows = m?.platform === 'windows';
  const candidate = available.find(server => server.id === Number(selected));
  async function link(id: number, linked: boolean) {
    setPending(true);
    try {
      await hostsApi.link(host.id, id, linked);
      setSelected('');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось изменить привязку сервера', 'error');
    } finally {
      setPending(false);
    }
  }
  async function changeInterval(seconds: number) {
    setPending(true);
    try {
      await hostsApi.setInterval(host.id, seconds);
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось изменить интервал отправки метрик', 'error');
    } finally {
      setPending(false);
    }
  }
  async function installUpdate() {
    if (!update?.available || updating || busy) return;
    if (!await confirm({
      title: 'Обновить агент?',
      message: host.name + ' · ' + update.release + ' → ' + update.latest + '. Служба перезапустится. Если новая версия не подтвердит связь с панелью, установщик попробует вернуть прежнюю сборку.',
      confirmLabel: 'Обновить агент',
    })) return;
    setPending(true);
    try {
      await hostsApi.update(host.id);
      toast('Задание создано. Агент получит его при следующем подключении.', 'success');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось обновить агент', 'error');
    } finally { setPending(false); }
  }
  async function installBySsh() {
    if (!host.online || !sshId || busy || update) return;
    if (!await confirm({
      title: 'Обновить агент по SSH?',
      message: 'Хост «' + host.name + '» · ' + (names.get(sshId) ?? 'сервер') + ' №' + sshId +
        '. Панель использует сохранённый доступ SSH, проверит регистрацию и перезапустит службу агента. Следующие обновления будут доступны без SSH.',
      confirmLabel: 'Обновить по SSH',
    })) return;
    setPending(true);
    try {
      await hostsApi.sshUpgrade(host.id, sshId, panelUrl.trim());
      toast('Обновление по SSH запрошено', 'success');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось запустить обновление по SSH', 'error');
    } finally { setPending(false); }
  }
  async function enableSirena() {
    if (busy || !await confirm({
      title: 'Включить Сирену на «' + host.name + '»?',
      message: 'Windows-агент будет передавать показатели защиты и счётчики событий. Параметры мониторинга сохранятся.',
      confirmLabel: 'Включить',
    })) return;
    setPending(true);
    try {
      await hostsApi.enableWindowsSirena(host.id);
      toast('Сирена включена. Данные появятся после следующего замера.', 'success');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось включить Сирену', 'error');
    } finally { setPending(false); }
  }
  async function prepareUpdate(onlyUpdates: boolean) {
    setPending(true);
    try { setUpgrade((await hostsApi.helper(host.id, panelUrl.trim(), windows ? 'windows' : 'linux',onlyUpdates)).command); }
    catch (e) { toast(e instanceof Error ? e.message : 'Не удалось получить команду', 'error'); }
    finally { setPending(false); }
  }
  async function revoke() {
    if (!await confirm({
      title: 'Отозвать доступ агента?',
      message: 'Сервер «' + host.name + '» исчезнет из мониторинга. Служба останется на сервере. Для повторного подключения понадобится новое приглашение.',
      danger: true, confirmLabel: 'Отозвать доступ',
    })) return;
    setPending(true);
    try {
      await hostsApi.revoke(host.id);
      toast('Доступ агента отозван', 'success');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось отозвать доступ агента', 'error');
    } finally {
      setPending(false);
    }
  }
  return <li className="flex flex-wrap items-center gap-3 py-3 text-sm">
    <div className="flex-1 min-w-0 basis-56 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="break-all">{host.name}</strong>
        <StatusBadge>{host.kind === 'local' ? 'Панель · Локальный' : windows ? 'Агент Windows' : 'Агент'}</StatusBadge>
        <StatusBadge tone={host.online ? 'ok' : 'warn'}>{host.online ? 'На связи' : 'Нет связи'}</StatusBadge>
      </div>
      <p className="font-mono break-all text-xs text-muted">{host.hostname} {m && '· ' + m.arch + ' · ' + m.version}</p>
      <p className="text-xs text-muted">Последняя связь · {new Date(host.lastSeen).toLocaleString('ru-RU')}</p>
    </div>
    {m ? <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
      {[
        windows ? ['Режим', host.kind === 'agent' && host.sirenaAvailable ? 'Мониторинг и Sirena' : 'Мониторинг'] : ['Нагрузка за 1 мин', m.load1?.toFixed(2) ?? '—'],
        ['Доступно ОЗУ', formatBytes(m.memoryAvailableBytes) + ' / ' + formatBytes(m.memoryTotalBytes)],
        ['Свободно на диске', m.diskTotalBytes ? formatBytes(m.diskFreeBytes) + ' / ' + formatBytes(m.diskTotalBytes) : '—'],
        ['Время работы', Math.floor(m.uptimeSeconds / 3600) + ' ч ' + Math.floor(m.uptimeSeconds % 3600 / 60) + ' мин'],
      ].map(([label, value]) => <div key={label}><dt className="text-muted">{label}</dt><dd className="mt-1 font-mono">{value}</dd></div>)}
    </dl> : <span className="text-muted">Метрик пока нет</span>}
    {host.kind === 'agent' && <div className="flex items-center flex-wrap gap-3">
      <label className="text-xs text-muted">Отправка метрик
        <select className="control-field block mt-1 text-ink" aria-label={'Отправка метрик · ' + host.name}
          value={host.intervalSeconds} disabled={busy} onChange={(e) => void changeInterval(Number(e.target.value))}>
          {[10, 20, 60].map(sec => <option key={sec} value={sec}>Каждые {sec} с</option>)}
        </select>
      </label>
      {host.desiredRevision !== host.appliedRevision && <StatusBadge tone="warn">Ждём подтверждения агента</StatusBadge>}
      {update && <div className="space-y-1">
        <p className="text-xs text-muted">Сборка агента · {update.release}</p>
        {updating ? <StatusBadge tone="warn">{update.state === 'queued' ? 'Ждём связи с агентом' : 'Обновление агента'} · {update.requested}</StatusBadge>
          : update.available ? <Button tone="primary" disabled={busy || !host.online} onClick={installUpdate}>Обновить агент до {update.latest}</Button>
          : <StatusBadge tone="ok">Агент актуален</StatusBadge>}
        {update.available && !updating && ['failed','denied','expired','cancelled','unknown'].includes(update.state) &&
          <p role="status" className="text-xs text-warn">{update.state === 'unknown'
            ? 'Нет подтверждения. Сверьте сборку перед повтором.' : 'Обновление не завершено. Проверьте связь с GitHub и журнал службы.'}</p>}
      </div>}
      <Button tone="danger" disabled={busy} onClick={revoke}>Отозвать доступ</Button>
    </div>}
    {host.kind === 'agent' && (available.length > 0 || host.serverIds.length > 0) && (
      <div className="basis-full min-w-0 flex flex-wrap items-center gap-2">
        <p className="basis-full text-xs text-muted">Привяжите только записи этой машины. {windows ? 'Привязка доступна для учёта серверов.' : 'Их плагины появятся в разделе заданий.'} Доступ по SSH сохранится.</p>
        {host.serverIds.map(id => {
          const label = names.get(id) ?? 'Сервер №' + id;
          return <span key={id} className="inline-flex items-center gap-1 pl-3 bg-soft rounded-lg max-w-full">
            <span className="break-all">{label}</span>
            <IconButton aria-label={'Отвязать · ' + label} disabled={busy} onClick={() => link(id, false)}><X size={15} /></IconButton>
          </span>;
        })}
        {!!available.length && <>
          <div className="w-full sm:w-72 min-w-0">
            <select className="control-field" aria-label={'SSH-сервер · ' + host.name} value={candidate ? selected : ''}
              disabled={busy} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Выберите SSH-сервер</option>
              {available.map(server => <option key={server.id} value={server.id}>{server.name} · {server.host} · №{server.id}</option>)}
            </select>
          </div>
          <Button disabled={busy || !candidate} onClick={() => candidate && link(candidate.id, true)}>Привязать</Button>
        </>}
      </div>
    )}
    {sshUpgrade && sshUpgrade.state !== 'idle' &&
      <p className="basis-full" role="status"><StatusBadge tone={sshUpgrade.state === 'failed' ? 'bad' : sshUpgrade.state === 'running' ? 'warn' : 'ok'}>
        {sshUpgrade.message}
      </StatusBadge></p>}
    {m?.version === '1.4.0' && !update && sshIds.length > 0 && sshUpgrade?.state !== 'running' && sshUpgrade?.state !== 'succeeded' &&
      <form className="basis-full min-w-0 flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); void installBySsh(); }}>
        <label className="min-w-0 flex-1 basis-52 text-muted">Сохранённый доступ SSH
          <select className="control-field mt-1.5 w-full text-ink" value={sshId ?? ''} disabled={busy}
            onChange={e => setSshSelection(e.target.value)}>
            {sshIds.length > 1 && <option value="">Выберите сервер</option>}
            {sshIds.map(id => <option key={id} value={id}>{names.get(id) ?? 'Сервер'} · №{id}</option>)}
          </select>
        </label>
        <div className="min-w-0 flex-1 basis-60">
          <Field label="Адрес панели при регистрации" type="url" required pattern="https://.+" disabled={busy}
            value={panelUrl} onChange={e => { setPanelUrl(e.target.value); setUpgrade(''); }} />
        </div>
        <Button type="submit" tone="primary" disabled={!host.online || !sshId || busy}>Обновить агент по SSH</Button>
        <p className="basis-full text-xs text-muted">{!host.online && 'Дождитесь подключения агента. '}{windows ? 'Нужен доступ по SSH с правами администратора Windows и PowerShell.' : 'Нужен доступ по SSH от root или sudo без пароля.'} Права плагинов сохранятся.</p>
      </form>}
    {host.kind === 'agent' && m && (!update || (windows && (!host.sirenaAvailable || host.sirenaResponse === false))) &&
      <details className="basis-full text-sm space-y-2">
        <summary className="text-brand cursor-pointer">{!update ? sshIds.length ? 'Обновить вручную' : 'Подключить обновления из панели' : host.sirenaAvailable ? 'Настроить проверки Defender' : 'Подключить Sirena для Windows'}</summary>
        <p className="text-xs text-muted">Выполните один раз на этой машине {windows ? 'в PowerShell администратора' : 'в терминале Linux'}. Регистрация сохранится. Для следующих обновлений достаточно кнопки в панели.</p>
        <Field label="Адрес панели для обновления" type="url" disabled={busy} value={panelUrl} onChange={e => { setPanelUrl(e.target.value); setUpgrade(''); }} />
        <div className="flex flex-wrap gap-2">
          {!update && <Button disabled={busy} onClick={() => prepareUpdate(true)}>Только обновления агента</Button>}
          {windows && <Button disabled={busy} onClick={() => prepareUpdate(false)}>Обновления, аудит и проверки Defender</Button>}
        </div>
        {upgrade && <AgentCommand label="Команда обновления" value={upgrade} />}
      </details>}
    {host.kind === 'agent' && windows && host.sirenaAvailable &&
      <div className="basis-full flex items-center gap-3 text-sm">
        <span>Сирена</span>
        {host.sirenaEnabled === undefined ? <span className="text-muted">Установите плагин в каталоге панели</span>
          : host.sirenaEnabled ? <StatusBadge tone="ok">Мониторинг включён</StatusBadge>
          : <Button disabled={busy || !host.online} onClick={enableSirena}>Включить</Button>}
      </div>}
    {host.kind === 'agent' && !windows && <AgentManagementPanel host={host} names={names} busy={busy} />}
  </li>;
}

export function HostMonitor({ initiallyOpen, servers, onAddSsh }: { initiallyOpen: boolean; servers: InventoryServer[]; onAddSsh?: () => void }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [hosts, setHosts] = useState<MonitoredHost[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const next = await hostsApi.list();
        if (cancelled) return;
        setHosts(next);
        setError('');
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Не удалось обновить мониторинг');
      }
    }
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 20_000);
    return () => { window.clearInterval(timer); cancelled = true; };
  }, [revision]);

  useEffect(() => {
    const waiting = hosts?.some(h => h.kind === 'agent' && h.online &&
      (h.update?.state === 'queued' || h.desiredRevision !== h.appliedRevision));
    if (!waiting && !hosts?.some(h => h.kind === 'agent' &&
      (h.sshUpgrade?.state === 'running' || h.update?.state === 'running'))) return;
    const poll = window.setTimeout(() => { if (!document.hidden) setRevision(n => n + 1); }, waiting ? 1000 : 3000);
    return () => window.clearTimeout(poll);
  }, [hosts]);

  const linked = new Set(hosts?.flatMap(host => host.kind === 'agent' ? host.serverIds : []));
  const ssh = servers.filter(server => server.remote_panel_id === null);
  const names = new Map(ssh.map(server => [server.id, server.name]));
  const available = ssh.filter(server => !linked.has(server.id));

  return <section className="mb-4 bg-card rounded-xl border border-line px-4 py-2">
    <div className="flex flex-wrap gap-2 items-center">
      <Button tone="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Activity size={17} className="text-brand" /> Мониторинг серверов
        {hosts && !error && <span className="font-mono text-xs">{hosts.filter(h => h.online).length}/{hosts.length}</span>}
        <ChevronDown size={16} className={open ? 'rotate-180' : ''} />
      </Button>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {onAddSsh && <Button tone="quiet" onClick={onAddSsh}>Подключить по SSH</Button>}
        <IconButton aria-label="Обновить мониторинг" onClick={refresh}><RefreshCw size={16} /></IconButton>
      </div>
    </div>
    {error && <p role="alert" className="py-2 text-sm text-warn">{error}</p>}
    {open && !error && <>
      <p className="py-2 text-xs text-muted">Агенты передают метрики по HTTPS. На Linux доступно управление разрешёнными службами плагинов по WSS.</p>
      {hosts?.length ? <ul className="border-t border-line divide-y divide-line">{hosts.map(host => <HostRow key={host.id} host={host} refresh={refresh} available={available} names={names} />)}</ul>
        : <p className="text-sm py-2">{hosts ? 'Нет подключённых серверов мониторинга' : 'Загружаем метрики…'}</p>}
    </>}
  </section>;
}
