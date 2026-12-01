import React, { useEffect, useState } from 'react';
import { Puzzle, Play, RefreshCw, Trash2, Copy } from 'lucide-react';
import type { Server, ServerPluginInstanceInfo } from '../types';
import { api } from '../api';
import { useFeedback } from './ui/feedback-context';

interface NodePluginsProps {
  server: Server;
  readOnly?: boolean;
}

const STATUS_LABEL: Record<ServerPluginInstanceInfo['status'], { text: string; cls: string }> = {
  not_installed: { text: 'Не установлен', cls: 'text-faint bg-soft' },
  running: { text: 'Работает', cls: 'text-ok bg-ok-soft' },
  stopped: { text: 'Остановлен', cls: 'text-warn bg-warn-soft' },
  missing: { text: 'Контейнер не найден', cls: 'text-warn bg-warn-soft' },
  error: { text: 'Ошибка', cls: 'text-bad bg-bad-soft' },
};

/**
 * Карточка декларативных Docker-плагинов (из официального или сторонних каталогов) на странице конкретной ноды.
 */
export const NodePlugins: React.FC<NodePluginsProps> = ({ server, readOnly = false }) => {
  const { toast, confirm } = useFeedback();
  const [items, setItems] = useState<ServerPluginInstanceInfo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const isLocal = server.remote_panel_id === null;

  useEffect(() => {
    if (!isLocal) return;
    let cancelled = false;
    api
      .getServerPlugins(server.id)
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [server.id, isLocal]);

  if (!isLocal || items.length === 0) return null;

  const updateItem = (updated: ServerPluginInstanceInfo) => {
    setItems((prev) => prev.map((it) => (it.plugin_id === updated.plugin_id ? updated : it)));
  };

  const handleInstall = async (item: ServerPluginInstanceInfo) => {
    setBusy(item.plugin_id);
    try {
      const updated = await api.installServerPlugin(server.id, item.plugin_id);
      updateItem(updated);
      toast(`Плагин «${item.name}» запущен на ноде`, 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleCheck = async (item: ServerPluginInstanceInfo) => {
    setBusy(item.plugin_id);
    try {
      const updated = await api.checkServerPlugin(server.id, item.plugin_id);
      updateItem(updated);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async (item: ServerPluginInstanceInfo) => {
    const ok = await confirm({
      title: `Удалить «${item.name}» с ноды?`,
      message: `Контейнер ${item.container_name} будет остановлен и удалён с ноды «${server.name}».`,
      danger: true,
      confirmLabel: 'Удалить',
    });
    if (!ok) return;
    setBusy(item.plugin_id);
    try {
      await api.removeServerPlugin(server.id, item.plugin_id);
      updateItem({ ...item, status: 'not_installed', last_error: null, outputs: [] });
      toast(`Плагин «${item.name}» удалён с ноды`, 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const copy = (value: string, label: string) => {
    navigator.clipboard?.writeText(value).then(
      () => toast(`Скопировано: ${label}`, 'success'),
      () => toast('Не удалось скопировать', 'error'),
    );
  };

  return (
    <div className="space-y-2.5 pt-2 border-t border-line">
      {items.map((item) => {
        const st = STATUS_LABEL[item.status];
        const isBusy = busy === item.plugin_id;
        return (
          <div key={item.plugin_id} className="bg-paper border border-line rounded-xl p-3 space-y-2.5 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <Puzzle className="w-3.5 h-3.5 text-muted shrink-0" />
                  <span className="font-medium text-ink">{item.name}</span>
                  <span className={`px-2 py-0.5 rounded-full text-xs ${st.cls}`}>{st.text}</span>
                </div>
                <p className="text-faint mt-0.5">{item.short_description}</p>
              </div>
              {!readOnly && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {item.status === 'not_installed' ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleInstall(item)}
                      className="inline-flex items-center gap-1 bg-brand text-on-accent font-semibold px-2.5 py-1.5 rounded-lg btn-press disabled:opacity-50"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>{isBusy ? 'Запуск…' : 'Установить'}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleCheck(item)}
                        title="Проверить статус"
                        className="p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRemove(item)}
                        title="Удалить с ноды"
                        className="p-1.5 bg-soft hover:bg-bad-soft border border-line rounded-lg text-muted hover:text-bad transition disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {item.last_error && <p className="text-bad break-all">{item.last_error}</p>}

            {item.outputs.length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-line/70">
                {item.outputs.map((out) => (
                  <div key={out.label} className="flex items-center justify-between gap-2 bg-card border border-line rounded-lg px-2.5 py-1.5">
                    <div className="min-w-0">
                      <span className="text-faint mr-2">{out.label}:</span>
                      <span className="font-mono text-ink break-all">{out.value}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => copy(out.value, out.label)}
                      aria-label={`Скопировать ${out.label}`}
                      className="p-1 text-muted hover:text-ink shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
