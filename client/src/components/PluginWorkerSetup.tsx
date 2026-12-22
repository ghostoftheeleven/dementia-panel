import { useState } from 'react';
import { hostsApi, type PluginWorker } from '../api/hosts';
import { AgentCommand } from './AgentCommand';
import { Button, Field, StatusBadge } from './ui/Controls';
import { useFeedback } from './ui/feedback-context';

export function PluginWorkerSetup({ hostId, worker, refresh }: {
  hostId: number;
  worker: PluginWorker;
  refresh: () => void;
}) {
  const { confirm, toast } = useFeedback();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const { pluginId, commit, sha256, ready, servers } = worker;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId) || !/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  const assigned = servers.some(s => s.enabled);

  async function change(server?: PluginWorker['servers'][number]) {
    const enable = !server?.enabled;
    setBusy(true);
    try {
      if (!await confirm({
        title: enable ? 'Передать управление агенту?' : 'Вернуть управление по SSH?',
        message: worker.name + ' · ' + (server?.name ?? address) + '. ' + (enable
          ? 'Убедитесь, что выбрана нужная машина. Агент получит конфигурацию и ключи при установке и синхронизации. При потере связи автоматического переключения на SSH не будет.'
          : 'Панель снова будет использовать сохранённые данные подключения.'),
        confirmLabel: enable ? 'Использовать агент' : 'Вернуть SSH',
      })) return;
      if (server) await hostsApi.worker(hostId, server.id, pluginId, enable);
      else await hostsApi.createNode(hostId, worker, name.trim(), address.trim());
      toast(server ? 'Настройки управления сохранены' : 'Нода добавлена. Откройте плагин для установки.', 'success');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось сохранить настройки', 'error');
    } finally { setBusy(false); }
  }

  return <details className="text-sm border-t border-line pt-2">
    <summary className="cursor-pointer font-semibold">{worker.name} · {assigned ? 'Управление через агент' : 'Настроить через агент'}</summary>
    <div className="space-y-3 mt-2">
      <p>Для установки, настройки и обновления нужен Linux-агент {worker.protocol ? '1.2' : '1.3'} или новее с управлением и Python 3. Выполните на ноде команду установки или обновления исполнителя. Она разрешает плагину менять системные настройки и контейнеры с правами root.</p>
      <AgentCommand label={'Установить исполнитель · ' + worker.name} value={'sudo velafall-agent-helper enable-plugin ' + pluginId + ' ' + sha256 + ' ' + commit} />
      <StatusBadge tone={ready ? 'ok' : 'warn'}>{ready ? 'Исполнитель подключён' : 'Нет связи с исполнителем'}</StatusBadge>
      {!worker.protocol && servers.length > 0 && <p className="text-muted">Выберите существующую ноду этой машины. Транспорт других плагинов не изменится.</p>}
      {servers.map(server => <div key={server.id} className="flex flex-wrap gap-2 items-center">
        <span>{server.name} · №{server.id}</span>
        <Button tone="secondary" disabled={busy || (!server.enabled && (!ready || assigned))} onClick={() => change(server)}>
          {server.enabled ? 'Вернуть SSH' : 'Перевести на агент'}
        </Button>
      </div>)}
      {!assigned && ready && <form className="flex flex-wrap gap-2 items-end" onSubmit={e => { e.preventDefault(); void change(); }}>
        <Field label="Название ноды" required maxLength={64} value={name} onChange={e => setName(e.target.value)} />
        <Field label="Публичный IP или домен" required value={address} onChange={e => setAddress(e.target.value)} />
        <Button type="submit" disabled={busy}>Добавить ноду без SSH</Button>
      </form>}
      <details>
        <summary className="cursor-pointer text-muted">Отозвать разрешение на ноде</summary>
        <AgentCommand label="Отключить исполнитель" value={'sudo velafall-agent-helper disable-plugin ' + pluginId} />
      </details>
    </div>
  </details>;
}
