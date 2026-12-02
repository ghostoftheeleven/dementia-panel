import React, { useEffect, useRef, useState } from 'react';
import {
  Server as ServerIcon,
  Play,
  Settings2,
  RefreshCw,
  Trash2,
  KeyRound,
  Shield,
  Pencil,
  AlertTriangle,
  Zap,
  ScanSearch,
  ArrowUpCircle,
  MoreHorizontal,
} from 'lucide-react';
import type { Server } from '../types';
import { api } from '../api';
import { ProtocolBadge } from './ProtocolBadge';
import { ProbeBadges } from './ProbeBadges';
import { NodeResources } from './NodeResources';
import { useFeedback } from './ui/feedback-context';

interface NodeDetailsProps {
  server: Server;
  /** Показывать блок ресурсов внутри карточки (false — когда NodeResources вынесен в отдельную колонку) */
  showResources?: boolean;
  onInstallServer: (server: Server) => void;
  onEditParams: (server: Server) => void;
  onServerDeleted: (id: number) => void;
  onEditServer: (server: Server) => void;
  onServerChanged: () => void;
}

const STATUS_LABELS: Record<Server['status'], string> = {
  online: 'AmneziaWG активен',
  installing: 'Идёт установка',
  offline: 'Недоступен',
  error: 'Ошибка',
  uninstalled: 'Не установлен',
};

const STATUS_CLASS: Record<Server['status'], string> = {
  online: 'bg-ok-soft text-ok',
  installing: 'bg-warn-soft text-warn',
  error: 'bg-bad-soft text-bad',
  offline: 'bg-bad-soft text-bad',
  uninstalled: 'bg-soft text-muted',
};

const actionButton =
  'flex items-center gap-1.5 bg-soft hover:bg-soft-2 text-ink text-xs font-medium px-3 py-2 rounded-lg border border-line transition disabled:opacity-50';

const menuItemClass =
  'w-full flex items-center gap-2.5 px-3 py-2 text-xs text-ink hover:bg-soft rounded-md transition text-left disabled:opacity-50';

/**
 * Карточка выбранной ноды: состояние, основные действия (+ меню второстепенных), предупреждения и параметры
 * обфускации. Живёт в инспекторе справа от карты и в режиме «Список».
 */
export const NodeDetails: React.FC<NodeDetailsProps> = ({
  server,
  showResources = true,
  onInstallServer,
  onEditParams,
  onServerDeleted,
  onEditServer,
  onServerChanged,
}) => {
  const vless = server.protocol === 'vless';
  const protocolName = vless ? 'VLESS Reality' : 'AmneziaWG';
  const { toast, confirm, alert: showAlert } = useFeedback();
  const [busy, setBusy] = useState<'ssh' | 'sync' | 'scan' | 'apply' | 'upgrade' | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const run = async (kind: NonNullable<typeof busy>, task: () => Promise<void>, refresh = true) => {
    setBusy(kind);
    try {
      await task();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(null);
      if (refresh) onServerChanged();
    }
  };

  const handleScan = () =>
    run('scan', async () => {
      const res = await api.scanServer(server.id);
      await showAlert(res.message, 'Результат сканирования');
    });

  const handleUpgrade = async () => {
    const ok = await confirm({
      title: `Перейти на AmneziaWG ${server.latest_awg_version}.x?`,
      message:
        `Нода «${server.name}»: будут сгенерированы параметры актуальной версии, AmneziaWG переустановлен с последним образом (клиенты сохраняются). ` +
        'Все пользователи должны обновить подписку или конфигурацию.',
      confirmLabel: 'Обновить',
    });
    if (!ok) return;
    await run('upgrade', async () => {
      const res = await api.upgradeProtocol(server.id);
      if (res.success) toast('Сервер переведён на актуальную версию AmneziaWG.', 'success');
      else toast(`Ошибка переустановки: ${res.error}`, 'error');
    });
  };

  const handleTestSsh = () =>
    run(
      'ssh',
      async () => {
        const res = await api.testSsh(server.id);
        toast(res.message ?? 'SSH-подключение работает', 'success');
      },
      false
    );

  const handleSync = () =>
    run('sync', async () => {
      const res = await api.syncServer(server.id);
      if (res.success) toast(vless ? 'Клиенты успешно синхронизированы на сервере' : 'Пиры успешно синхронизированы на сервере', 'success');
      else toast(`Ошибка синхронизации: ${res.error}`, 'error');
    });

  const handleApply = () =>
    run('apply', async () => {
      const res = await api.applyServer(server.id);
      if (res.success) toast(vless ? 'Параметры Reality применены' : 'Параметры применены, AmneziaWG перезапущен', 'success');
      else toast(`Ошибка применения: ${res.error}`, 'error');
    });

  const handleDelete = async () => {
    if (!(await confirm({ title: 'Удалить сервер?', message: `Удалить сервер "${server.name}" из панели вместе со всеми его клиентами?`, danger: true, confirmLabel: 'Удалить' }))) return;
    const managedServices = [
      ...(server.status !== 'uninstalled' ? [protocolName] : []),
      ...(server.rustdesk_public_key ? ['RustDesk Server'] : []),
    ];
    const teardown = managedServices.length > 0 && (await confirm({
      title: 'Остановить службы на ноде?',
      message:
        `Остановить и удалить ${managedServices.join(' и ')} на самой ноде?\n\n` +
        '«Остановить» — выбранные службы будут отключены.\n' +
        '«Только из панели» — удалить ноду из панели, установленные службы продолжат работать.',
      danger: true,
      confirmLabel: 'Остановить',
      cancelLabel: 'Только из панели',
    }));
    try {
      await api.deleteServer(server.id, { teardown });
      onServerDeleted(server.id);
    } catch (err: any) {
      if (teardown && (await confirm({ message: `${err.message}\n\nУдалить сервер из панели принудительно?`, danger: true, confirmLabel: 'Удалить принудительно' }))) {
        try {
          await api.deleteServer(server.id, { force: true });
          onServerDeleted(server.id);
        } catch (e: any) {
          toast(e.message, 'error');
        }
      } else {
        toast(err.message, 'error');
      }
    }
  };

  const partner = server.remote_panel_id !== null;
  const isInstalled = server.status !== 'uninstalled';

  return (
    <div className="space-y-4">
      {/* Заголовок */}
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-soft border border-line flex items-center justify-center flex-shrink-0">
          <ServerIcon className="w-4 h-4 text-muted" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-semibold text-ink tracking-tight break-all">{server.name}</h2>
            <ProtocolBadge protocol={server.protocol} />
            <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_CLASS[server.status]}`}>
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              {vless && server.status === 'online' ? 'VLESS активен' : STATUS_LABELS[server.status]}
            </span>
          </div>
          <div className="text-xs text-muted mt-0.5 font-mono break-all">{server.host}</div>
        </div>
      </div>

      {/* Основные действия + выпадающее меню второстепенных */}
      <div className="flex flex-wrap items-center gap-2">
        {partner ? (
          <span className="text-xs text-warn bg-warn-soft border border-line px-3 py-1.5 rounded-lg">Нода партнёра · {server.remote_panel_name}</span>
        ) : !isInstalled ? (
          <button onClick={() => onInstallServer(server)} className="flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-3.5 py-2 rounded-lg transition btn-press">
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Установить {protocolName}</span>
          </button>
        ) : null}

        {isInstalled && server.status !== 'installing' && (
          <button onClick={handleSync} disabled={busy === 'sync'} className={partner ? actionButton : 'flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-3.5 py-2 rounded-lg transition btn-press disabled:opacity-50'} title="Синхронизировать конфигурацию на сервере">
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
            <span>Синхронизация</span>
          </button>
        )}

        {!partner && (
          <button onClick={() => onEditParams(server)} className={actionButton} title={vless ? 'Настроить маскировку Reality' : 'Настроить заголовки и мусорные пакеты'}>
            <Settings2 className="w-3.5 h-3.5 text-muted" />
            <span>{vless ? 'Параметры Reality' : 'Параметры AWG'}</span>
          </button>
        )}

        {!partner && (
          <div ref={menuRef} className="relative">
            <button
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Дополнительные действия"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              title="Дополнительные действия"
              className="p-2 text-muted hover:text-ink bg-soft hover:bg-soft-2 border border-line rounded-lg transition"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1.5 w-52 bg-card border border-line rounded-xl shadow-pop p-1 z-20 animate-in fade-in"
              >
                <button
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onEditServer(server); }}
                  className={menuItemClass}
                >
                  <Pencil className="w-3.5 h-3.5 text-muted" />
                  <span>Настройки сервера</span>
                </button>
                <button
                  role="menuitem"
                  disabled={busy === 'ssh'}
                  onClick={() => { setMenuOpen(false); handleTestSsh(); }}
                  className={menuItemClass}
                >
                  <KeyRound className="w-3.5 h-3.5 text-muted" />
                  <span>{busy === 'ssh' ? 'Проверка SSH...' : 'Тест SSH'}</span>
                </button>
                {!vless && (server.status === 'uninstalled' || server.status === 'error') && (
                  <button
                    role="menuitem"
                    disabled={busy === 'scan'}
                    onClick={() => { setMenuOpen(false); handleScan(); }}
                    className={menuItemClass}
                  >
                    <ScanSearch className="w-3.5 h-3.5 text-muted" />
                    <span>{busy === 'scan' ? 'Сканирование...' : 'Сканировать ноду'}</span>
                  </button>
                )}
                {isInstalled && (
                  <button
                    role="menuitem"
                    onClick={() => { setMenuOpen(false); onInstallServer(server); }}
                    className={menuItemClass}
                  >
                    <Play className="w-3.5 h-3.5 text-muted" />
                    <span>Переустановить</span>
                  </button>
                )}
                <div className="my-1 border-t border-line" />
                <button
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); handleDelete(); }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-bad hover:bg-bad-soft rounded-md transition text-left"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Удалить сервер</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Ключевые реквизиты */}
      <dl className="grid grid-cols-2 gap-2 text-xs">
        {[
          ['SSH', String(server.ssh_port)],
          vless ? ['Порт', `${server.awg_port}/tcp`] : ['AWG', `${server.awg_port}/udp`],
          ...(!vless ? [
            ['Подсеть', server.subnet],
            ['Версия', `${server.awg_version >= 3 ? '3' : '1'}.x`],
          ] : []),
        ].map(([label, value]) => (
          <div key={label} className="bg-paper border border-line rounded-lg px-3 py-2">
            <dt className="text-faint">{label}</dt>
            <dd className="font-mono text-ink mt-0.5">{value}</dd>
          </div>
        ))}
      </dl>

      {server.probes && server.probes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Из стран:</span>
          <ProbeBadges probes={server.probes} showRtt />
        </div>
      )}

      {/* Системные ресурсы и графики истории */}
      {showResources && <NodeResources server={server} />}

      {/* Предупреждения и заметки */}
      {(server.needs_apply || server.needs_sync || server.last_error) && server.status !== 'uninstalled' && (
        <div className="bg-warn-soft border border-line rounded-xl p-3 flex flex-wrap items-start justify-between gap-3 text-xs">
          <div className="flex items-start gap-2 text-warn min-w-0">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              {server.needs_apply && <p>Параметры интерфейса изменены, но ещё не применены на сервере.</p>}
              {server.needs_sync && !server.needs_apply && <p>Изменения клиентов ещё не доставлены на сервер — панель повторит попытку автоматически.</p>}
              {server.last_error && <p className="break-all">Последняя ошибка: {server.last_error}</p>}
            </div>
          </div>
          {server.needs_apply && (
            <button onClick={handleApply} disabled={busy === 'apply'} className="flex items-center gap-1.5 bg-warn-soft text-warn font-medium px-3 py-1.5 rounded-lg border border-warn/30 transition disabled:opacity-50">
              <Zap className="w-3.5 h-3.5" />
              <span>{busy === 'apply' ? 'Применение...' : 'Применить сейчас'}</span>
            </button>
          )}
        </div>
      )}

      {partner && (
        <div className="bg-paper border border-line rounded-xl p-3 text-xs text-muted">
          Нода предоставлена панелью партнёра «{server.remote_panel_name}». Параметры, установку и обновления выполняет владелец; вы можете
          создавать на ней клиентов и выдавать её своим пользователям. Владелец видит ваших клиентов и может их заблокировать.
          {server.status === 'uninstalled' && server.last_error && <span className="block text-warn mt-1">{server.last_error}</span>}
        </div>
      )}

      {!vless && !partner && server.awg_version < server.latest_awg_version && (
        <div className="bg-info-soft border border-line rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="text-info">
            Используются параметры обфускации устаревшего AmneziaWG 1.x. Актуальная версия — {server.latest_awg_version}.x (S3/S4, диапазоны заголовков, защита заголовков).
          </span>
          <button onClick={handleUpgrade} disabled={busy === 'upgrade'} className="flex items-center gap-1.5 bg-info-soft text-info font-medium px-3 py-1.5 rounded-lg border border-info/30 transition disabled:opacity-50">
            <ArrowUpCircle className="w-3.5 h-3.5" />
            <span>{busy === 'upgrade' ? 'Обновление...' : `Перейти на ${server.latest_awg_version}.x`}</span>
          </button>
        </div>
      )}

      {!vless && server.managed_by === 'amnezia' && (
        <div className="bg-paper border border-line rounded-xl p-3 text-xs text-muted">
          Подключён контейнер приложения Amnezia (<span className="font-mono">{server.container_name}</span>). Управляйте клиентами только из панели:
          изменения в приложении Amnezia будут перезаписаны при синхронизации. Смена порта или «Переустановить» заменит его контейнером панели с теми же ключами и клиентами.
        </div>
      )}

      {!vless && !partner && server.status !== 'uninstalled' && (
        <div className="bg-paper border border-line rounded-xl p-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
          <span className="font-medium text-ink">ПО ноды:</span>
          {server.node_info_at ? (
            <>
              <span>
                amneziawg-go <strong className="font-mono text-ink">{server.node_awg_go || '—'}</strong>
              </span>
              <span>
                {server.node_awg_tools?.split(' ')[0] || 'утилиты'} <strong className="font-mono text-ink">{server.node_awg_tools?.split(' ')[1] || '—'}</strong>
              </span>
              {server.node_image && (
                <span title="Образ контейнера AmneziaWG и дата его сборки. Свежий образ ставится при переустановке">
                  образ <span className="font-mono text-ink break-all">{server.node_image}</span>
                  {server.node_image_created && <> от {new Date(server.node_image_created).toLocaleDateString('ru-RU')}</>}
                </span>
              )}
            </>
          ) : (
            <span className="text-faint">версии будут получены при следующем опросе ноды</span>
          )}
        </div>
      )}

      {!vless && !partner && server.node_update?.available === 1 && (
        <p className="text-xs text-warn">Доступно обновление AmneziaWG — запустите его в плагине «AmneziaWG» → «Обновления образов».</p>
      )}

      {vless ? (
        <dl className="grid grid-cols-2 gap-2 text-xs">
          <div className="bg-paper border border-line rounded-lg px-3 py-2">
            <dt className="text-faint">SNI</dt>
            <dd className="font-mono text-ink break-all mt-0.5">{server.reality_sni || '—'}</dd>
          </div>
          <div className="bg-paper border border-line rounded-lg px-3 py-2">
            <dt className="text-faint">Адрес маскировки</dt>
            <dd className="font-mono text-ink break-all mt-0.5">{server.reality_dest || '—'}</dd>
          </div>
          <div className="bg-paper border border-line rounded-lg px-3 py-2">
            <dt className="text-faint">Транспорт</dt>
            <dd className="font-mono text-ink break-all mt-0.5">{server.xray_transport === 'xhttp' ? `XHTTP ${server.xhttp_mode ?? 'auto'}` : 'TCP'}</dd>
          </div>
          <div className="bg-paper border border-line rounded-lg px-3 py-2">
            <dt className="text-faint">Вход через CDN</dt>
            <dd className={`font-mono break-all mt-0.5 ${server.cdn_error ? 'text-bad' : 'text-ink'}`}>
              {server.cdn_enabled && server.cdn_domain ? `${server.cdn_domain}:${server.cdn_port}` : 'выключен'}
            </dd>
          </div>
        </dl>
      ) : (
        <div className="bg-paper border border-line rounded-xl p-3 space-y-2 text-xs">
          <div className="flex items-center gap-2 text-muted">
            <Shield className="w-3.5 h-3.5 text-muted" />
            <span className="font-medium text-ink">Параметры AmneziaWG</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 font-mono">
            <span className="px-2 py-0.5 rounded bg-card border border-line text-muted">
              Jc: <strong className="text-ink font-medium">{server.jc}</strong>
            </span>
            <span className="px-2 py-0.5 rounded bg-card border border-line text-muted">
              Junk: <strong className="text-ink font-medium">{server.jmin}-{server.jmax}B</strong>
            </span>
            <span className="px-2 py-0.5 rounded bg-card border border-line text-muted">
              S1–S{server.s3 !== null ? 4 : 2}:{' '}
              <strong className="text-ink font-medium">{[server.s1, server.s2, server.s3, server.s4].filter((v) => v !== null).join('/')}B</strong>
            </span>
            <span className="px-2 py-0.5 rounded bg-card border border-line text-muted">
              H1-H4: <strong className="text-ink font-medium">{server.h1.includes('-') ? 'диапазоны' : 'значения'}</strong>
            </span>
            {server.header_protection_key && (
              <span className="px-2 py-0.5 rounded bg-card border border-line text-ink">
                Защита заголовков
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
