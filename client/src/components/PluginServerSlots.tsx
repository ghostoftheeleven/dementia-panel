import React, { useEffect, useState } from 'react';
import type { CatalogPluginItem, Server } from '../types';
import { useFeedback } from './ui/feedback-context';
import { pluginApiFetch } from './plugin-runtime-client';

/**
 * Один слот внешнего плагина на странице ноды. Модуль решает сам, есть ли у него
 * интерфейс для ноды: если `mountServerSlot` не экспортируется, слот остаётся пустым.
 */
const PluginServerSlotMount: React.FC<{
  plugin: CatalogPluginItem;
  server: Server;
  readOnly: boolean;
  onChanged: () => void;
}> = ({ plugin, server, readOnly, onChanged }) => {
  const hostRef = React.useRef<HTMLDivElement>(null);
  const { toast, confirm, alert } = useFeedback();
  const [error, setError] = useState<string | null>(null);

  const serverRef = React.useRef(server);
  const toastRef = React.useRef(toast);
  const confirmRef = React.useRef(confirm);
  const alertRef = React.useRef(alert);
  const onChangedRef = React.useRef(onChanged);
  useEffect(() => {
    serverRef.current = server;
    toastRef.current = toast;
    confirmRef.current = confirm;
    alertRef.current = alert;
    onChangedRef.current = onChanged;
  });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let disposed = false;
    let unmount: (() => void) | undefined;
    setError(null);

    const version = encodeURIComponent(plugin.installed_version || plugin.version);
    const url = `/plugin-assets/${encodeURIComponent(plugin.id)}/client.mjs?v=${version}`;
    import(/* @vite-ignore */ url)
      .then((mod: { mountServerSlot?: (container: HTMLElement, ctx: Record<string, unknown>) => (() => void) | void }) => {
        if (disposed || !hostRef.current || typeof mod.mountServerSlot !== 'function') return;
        const cleanup = mod.mountServerSlot(hostRef.current, {
          pluginId: plugin.id,
          version: plugin.installed_version || plugin.version,
          server: serverRef.current,
          getServer: () => serverRef.current,
          apiBase: `/api/p/${encodeURIComponent(plugin.id)}`,
          apiFetch: pluginApiFetch,
          readOnly,
          toast: (...args: unknown[]) => (toastRef.current as (...a: unknown[]) => void)(...args),
          confirm: (...args: unknown[]) => (confirmRef.current as (...a: unknown[]) => unknown)(...args),
          alert: (...args: unknown[]) => (alertRef.current as (...a: unknown[]) => unknown)(...args),
          onChanged: () => onChangedRef.current(),
        });
        if (typeof cleanup === 'function') unmount = cleanup;
      })
      .catch((err: unknown) => {
        if (!disposed) setError(err instanceof Error ? err.message : 'Не удалось загрузить модуль плагина');
      });

    return () => {
      disposed = true;
      try {
        unmount?.();
      } catch {
        // ошибка очистки не должна ронять страницу ноды
      }
      if (el) el.innerHTML = '';
    };
  }, [plugin.id, plugin.installed_version, plugin.version, server.id, readOnly]);

  return (
    <>
      {error && (
        <div className="bg-bad-soft border border-line rounded-xl p-3 text-xs text-bad">
          Ошибка загрузки модуля «{plugin.name}»: {error}
        </div>
      )}
      <div ref={hostRef} />
    </>
  );
};

/** Слоты всех установленных runtime-плагинов с клиентскими бандлами на странице конкретной ноды */
export const PluginServerSlots: React.FC<{
  plugins: CatalogPluginItem[];
  server: Server;
  readOnly?: boolean;
  onChanged: () => void;
}> = ({ plugins, server, readOnly = false, onChanged }) => {
  const mounted = plugins.filter((plugin) => plugin.installed && plugin.enabled && plugin.has_client_bundle);
  if (mounted.length === 0) return null;
  return (
    <>
      {mounted.map((plugin) => (
        <PluginServerSlotMount
          key={`${plugin.id}-${plugin.installed_version || plugin.version}`}
          plugin={plugin}
          server={server}
          readOnly={readOnly}
          onChanged={onChanged}
        />
      ))}
    </>
  );
};

