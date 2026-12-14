import React, { useState } from 'react';
import {
  Server as ServerIcon,
  Trash2,
  KeyRound,
  Pencil,
  AlertTriangle,
  Copy,
  RotateCw,
} from 'lucide-react';
import type { Server } from '../types';
import { api } from '../api';
import { ProbeBadges } from './ProbeBadges';
import { NodeResources } from './NodeResources';
import { useFeedback } from './ui/feedback-context';
import { SERVER_INDICATOR_BADGE, SERVER_INDICATOR_LABEL, serverIndicator } from '../serverHealth';
import { copyToClipboard } from '../utils';

interface NodeDetailsProps {
  server: Server;
  /** Показывать блок ресурсов внутри карточки (false — когда NodeResources вынесен в отдельный блок) */
  showResources?: boolean;
  onInstallServer?: (server: Server) => void;
  onEditParams?: (server: Server) => void;
  onServerDeleted: (id: number) => void;
  onEditServer: (server: Server) => void;
  onServerChanged: () => void;
}

const actionButton =
  'flex items-center gap-1.5 bg-soft hover:bg-soft-2 text-ink text-xs font-medium px-3 py-2 rounded-lg border border-line transition disabled:opacity-50';

/**
 * Карточка выбранного сервера (только функционал ядра панели: состояние, SSH, настройки и ресурсы).
 * Всё управление VPN и сервисами плагинов находится в рабочих областях соответствующих плагинов.
 */
export const NodeDetails: React.FC<NodeDetailsProps> = ({
  server,
  showResources = true,
  onServerDeleted,
  onEditServer,
  onServerChanged,
}) => {
  const { toast, confirm } = useFeedback();
  const [busySsh, setBusySsh] = useState(false);
  const [busyReboot, setBusyReboot] = useState(false);

  const handleTestSsh = async () => {
    setBusySsh(true);
    try {
      const res = await api.testSsh(server.id);
      toast(res.message ?? 'SSH-подключение работает', 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusySsh(false);
    }
  };

  const handleReboot = async () => {
    const ok = await confirm({
      title: 'Перезагрузить ноду?',
      message: `Отправить команду перезагрузки ОС на «${server.name}»?\n\nVPN и сервисы на ноде будут недоступны 1–2 минуты, пока сервер запускается.`,
      danger: true,
      confirmLabel: 'Перезагрузить',
    });
    if (!ok) return;
    setBusyReboot(true);
    try {
      const res = await api.rebootServer(server.id);
      toast(res.message ?? 'Команда перезагрузки отправлена на ноду', 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyReboot(false);
    }
  };

  const canCopySsh = server.remote_panel_id === null && typeof server.ssh_user === 'string' && typeof server.ssh_port === 'number';
  const handleCopySsh = async () => {
    if (!canCopySsh) return;
    const user = server.ssh_user || 'root';
    const command = server.ssh_port === 22 ? `ssh ${user}@${server.host}` : `ssh -p ${server.ssh_port} ${user}@${server.host}`;
    if (await copyToClipboard(command)) toast('Команда SSH скопирована', 'success');
    else toast('Не удалось скопировать команду SSH', 'error');
  };

  const handleDelete = async () => {
    if (!(await confirm({ title: 'Удалить сервер?', message: `Удалить сервер "${server.name}" из панели вместе со всеми его клиентами?`, danger: true, confirmLabel: 'Удалить' }))) return;
    const protocolName = server.protocol === 'vless' ? 'VLESS Reality' : 'AmneziaWG';
    const badges = server.plugin_badges ?? [];
    const managedServices = [
      ...(server.status !== 'uninstalled' && !badges.includes(protocolName) ? [protocolName] : []),
      ...badges,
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
  const badges = server.plugin_badges ?? [];
  const indicator = serverIndicator(server);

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
            <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${SERVER_INDICATOR_BADGE[indicator]}`}>
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              {SERVER_INDICATOR_LABEL[indicator]}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-0.5 min-w-0">
            <div className="text-xs text-muted font-mono break-all min-w-0">{server.host}</div>
            {canCopySsh && (
              <button
                type="button"
                onClick={handleCopySsh}
                aria-label="Скопировать команду SSH"
                title="Скопировать команду SSH"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-paper hover:bg-soft border border-line text-xs text-muted hover:text-ink transition shrink-0"
              >
                <Copy className="w-3 h-3" />
                <span>SSH</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Основные действия ядра */}
      <div className="flex flex-wrap items-center gap-2">
        {partner ? (
          <span className="text-xs text-warn bg-warn-soft border border-line px-3 py-1.5 rounded-lg">Нода партнёра · {server.remote_panel_name}</span>
        ) : (
          <>
            <button type="button" onClick={() => onEditServer(server)} className={actionButton}>
              <Pencil className="w-3.5 h-3.5 text-muted" />
              <span>Настройки сервера</span>
            </button>
            <button type="button" disabled={busySsh} onClick={handleTestSsh} className={actionButton}>
              <KeyRound className="w-3.5 h-3.5 text-muted" />
              <span>{busySsh ? 'Проверка SSH...' : 'Тест SSH'}</span>
            </button>
            <button
              type="button"
              disabled={busyReboot || server.status === 'installing'}
              onClick={handleReboot}
              className="flex items-center gap-1.5 bg-soft hover:bg-warn-soft text-warn text-xs font-medium px-3 py-2 rounded-lg border border-line transition disabled:opacity-50"
            >
              <RotateCw className={`w-3.5 h-3.5 ${busyReboot ? 'animate-spin' : ''}`} />
              <span>{busyReboot ? 'Перезагрузка...' : 'Перезагрузить'}</span>
            </button>
            <button
              type="button"
              onClick={handleDelete}
              className="flex items-center gap-1.5 bg-soft hover:bg-bad-soft text-bad text-xs font-medium px-3 py-2 rounded-lg border border-line transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Удалить сервер</span>
            </button>
          </>
        )}
      </div>

      {/* Базовые реквизиты сервера */}
      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div className="bg-paper border border-line rounded-lg px-3 py-2">
          <dt className="text-faint">SSH-порт</dt>
          <dd className="font-mono text-ink mt-0.5">{server.ssh_port}</dd>
        </div>
        <div className="bg-paper border border-line rounded-lg px-3 py-2">
          <dt className="text-faint">Установленные сервисы</dt>
          <dd className="text-ink mt-0.5">
            {badges.length > 0 ? badges.join(', ') : <span className="text-faint">нет</span>}
          </dd>
        </div>
      </dl>

      {server.probes && server.probes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Из стран:</span>
          <ProbeBadges probes={server.probes} showRtt />
        </div>
      )}

      {/* Системные ресурсы и графики истории */}
      {showResources && <NodeResources server={server} />}

      {/* Ошибка связи с хостом и ошибка установленного сервиса — это независимые состояния */}
      {server.monitor_error && indicator === 'bad' && (
        <div className="bg-bad-soft border border-line rounded-xl p-3 flex items-start gap-2 text-xs text-bad">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <p className="break-all">Ошибка связи: {server.monitor_error}</p>
        </div>
      )}
      {server.last_error && server.status !== 'uninstalled' && server.last_error !== server.monitor_error && (
        <div className="bg-warn-soft border border-line rounded-xl p-3 flex items-start gap-2 text-xs text-warn">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <p className="break-all">Последняя ошибка сервиса: {server.last_error}</p>
        </div>
      )}

      {partner && (
        <div className="bg-paper border border-line rounded-xl p-3 text-xs text-muted">
          Нода предоставлена панелью партнёра «{server.remote_panel_name}». Управление параметрами и обновлениями выполняет владелец.
          {server.status === 'uninstalled' && server.last_error && <span className="block text-warn mt-1">{server.last_error}</span>}
        </div>
      )}

      {/* Удерживаем ссылку на onServerChanged для совместимости пропсов */}
      {void onServerChanged}
    </div>
  );
};
