import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Link2,
  Stethoscope,
  Trash2,
  Power,
  Search,
  Plus,
  ArrowDownRight,
  ArrowUpRight,
  Server as ServerIcon,
  Users,
  Settings,
  RotateCcw,
  Archive,
  ArchiveRestore,
  Download,
  IdCard,
  ListChecks,
  Tags,
} from 'lucide-react';
import type { Subscriber, SubscriberTariff } from '../types';
import { api } from '../api';
import { parseServerDate, countryFlag, countryName, formatBytes } from '../utils';
import { useFeedback } from './ui/feedback-context';
import { SubscriberDetailsModal } from './SubscriberDetailsModal';
import { SubscriberTariffsModal } from './SubscriberTariffsModal';

interface SubscribersListProps {
  subscribers: Subscriber[];
  onAddSubscriber: () => void;
  onEditSubscriber: (sub: Subscriber) => void;
  onShowSubscription: (sub: Subscriber) => void;
  onSubscriberUpdated: (sub: Subscriber) => void;
  onSubscriberDeleted: (id: number) => void;
  readOnly?: boolean;
}

const subscriberText = (sub: Subscriber): string =>
  [sub.name, sub.group_name ?? '', (sub.tags ?? []).join(' '), sub.notes ?? ''].join(' ').toLowerCase();

export const SubscribersList: React.FC<SubscribersListProps> = ({
  subscribers,
  onAddSubscriber,
  onEditSubscriber,
  onShowSubscription,
  onSubscriberUpdated,
  onSubscriberDeleted,
  readOnly = false,
}) => {
  const { toast, confirm, alert } = useFeedback();
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [archiveView, setArchiveView] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [tariffs, setTariffs] = useState<SubscriberTariff[]>([]);
  const [tariffsOpen, setTariffsOpen] = useState(false);
  const [detailsId, setDetailsId] = useState<number | null>(null);
  const [bulkDays, setBulkDays] = useState<30 | 90>(30);
  const [bulkTariffId, setBulkTariffId] = useState('');
  const [bulkResetTraffic, setBulkResetTraffic] = useState(false);
  const [bulkUnarchive, setBulkUnarchive] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const writeProbeRef = useRef<HTMLButtonElement>(null);
  const [guestWriteLocked, setGuestWriteLocked] = useState(false);
  const writeLocked = readOnly || guestWriteLocked;

  const [page, setPage] = useState(0);

  useEffect(() => {
    const probe = writeProbeRef.current;
    if (!probe) return;
    const update = () => setGuestWriteLocked(probe.disabled);
    update();
    const observer = new MutationObserver(update);
    observer.observe(probe, { attributes: true, attributeFilter: ['disabled'] });
    return () => observer.disconnect();
  }, []);
  const diagnose = async (sub: Subscriber) => {
    try {
      const { reasons, remaining, nodes } = await api.getSubscriberDiagnostics(sub.id);
      const lines = [
        reasons.join(', ') || 'Доступ включён',
        remaining === null ? 'Без лимита трафика' : 'Осталось ' + formatBytes(remaining),
      ];
      if (!nodes.length) lines.push('Ноды не назначены');
      for (const node of nodes) {
        const route = node.bridge ? 'Мост «' + node.bridge + '»' + (node.direct ? ', запасной прямой адрес' : '') : 'Напрямую';
        lines.push('', node.name + ' · ' + (node.reason || (reasons.length ? 'Доступ ограничен' : route)));
        if (node.status === 'offline') lines.push('Нода временно недоступна');
        if (node.needs_sync || node.needs_apply) lines.push('Есть неприменённые изменения');
        lines.push(node.synced_at ? 'Синхронизация · ' + parseServerDate(node.synced_at).toLocaleString('ru-RU') : 'Нет отметки синхронизации');
      }
      await alert(lines.join('\n'), 'Диагностика · ' + sub.name);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка диагностики', 'error');
    }
  };

  const handleToggle = async (sub: Subscriber) => {
    try {
      const updated = await api.updateSubscriber(sub.id, {
        enabled: sub.enabled ? 0 : 1,
      });
      onSubscriberUpdated(updated);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка обновления пользователя', 'error');
    }
  };

  const handleResetTraffic = async (sub: Subscriber) => {
    if (!(await confirm(`Обнулить счётчик трафика пользователя "${sub.name}"?`))) return;
    try {
      onSubscriberUpdated(await api.resetSubscriberTraffic(sub.id));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка сброса трафика', 'error');
    }
  };

  const handleDelete = async (sub: Subscriber) => {
    if (!(await confirm({ message: `Удалить пользователя "${sub.name}" и все его конфигурации на серверах?`, danger: true, confirmLabel: 'Удалить' }))) return;
    try {
      await api.deleteSubscriber(sub.id);
      onSubscriberDeleted(sub.id);
      setSelectedIds((current) => {
        if (!current.has(sub.id)) return current;
        const next = new Set(current);
        next.delete(sub.id);
        return next;
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка удаления пользователя', 'error');
    }
  };

  const handleArchive = async (sub: Subscriber) => {
    try {
      const updated = sub.archived ? await api.unarchiveSubscriber(sub.id) : await api.archiveSubscriber(sub.id);
      onSubscriberUpdated(updated);
      toast(updated.archived ? `Пользователь «${sub.name}» архивирован` : `Пользователь «${sub.name}» восстановлен`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка изменения архива', 'error');
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      await api.downloadSubscribersCsv();
      toast('CSV с пользователями сохранён', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка выгрузки пользователей', 'error');
    } finally {
      setExporting(false);
    }
  };

  const groups = useMemo(() => {
    const names = new Set<string>();
    for (const sub of subscribers) {
      const group = sub.group_name?.trim();
      if (group) names.add(group);
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [subscribers]);

  const archiveCount = subscribers.filter((sub) => sub.archived).length;

  const effectiveGroupFilter = groups.includes(groupFilter) ? groupFilter : '';

  useEffect(() => {
    if (!selectedIds.size || tariffs.length > 0 || typeof api.getSubscriberTariffs !== 'function') return;
    let cancelled = false;
    void Promise.resolve().then(() => api.getSubscriberTariffs())
      .then((items) => { if (!cancelled) setTariffs(Array.isArray(items) ? items : []); })
      .catch((err: unknown) => toast(err instanceof Error ? err.message : 'Ошибка загрузки тарифов', 'error'));
    return () => { cancelled = true; };
  }, [selectedIds.size, tariffs.length, toast]);

  const filteredSubscribers = subscribers.filter((sub) => {
    if (Boolean(sub.archived) !== archiveView) return false;
    if (effectiveGroupFilter && sub.group_name !== effectiveGroupFilter) return false;
    return subscriberText(sub).includes(search.toLowerCase());
  });

  const pages = Math.ceil(filteredSubscribers.length / 50);
  const current = Math.max(0, Math.min(page, pages - 1));
  const shown = filteredSubscribers.slice(current * 50, current * 50 + 50);
  const visibleIds = shown.map((sub) => sub.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  const toggleSelect = (id: number) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleVisible = () => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  };

  const applyBulk = async () => {
    if (!selectedIds.size || bulkBusy) return;
    const tariffId = bulkTariffId ? Number(bulkTariffId) : null;
    const payload: {
      subscriber_ids: number[];
      days?: number;
      tariff_id?: number;
      reset_traffic?: boolean;
      unarchive?: boolean;
    } = {
      subscriber_ids: [...selectedIds],
    };
    if (bulkResetTraffic) payload.reset_traffic = true;
    if (bulkUnarchive) payload.unarchive = true;
    if (tariffId) payload.tariff_id = tariffId;
    else payload.days = bulkDays;
    setBulkBusy(true);
    try {
      const result = await api.bulkExtendSubscribers(payload);
      for (const updated of result.subscribers) onSubscriberUpdated(updated);
      setSelectedIds(new Set());
      toast(`Продлено пользователей: ${result.updated}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка массового продления', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  // Части строки — общие для таблицы (широкий экран) и карточек (телефон)
  const nameOf = (sub: Subscriber) => (
    <span className="flex flex-wrap items-center gap-2 min-w-0">
      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${sub.enabled && !sub.suspended && !sub.archived ? 'bg-ok' : 'bg-faint'}`} />
      <span className="truncate">{sub.name}</span>
      {sub.country && (
        <span title={`Страна: ${countryName(sub.country)}`} className="text-sm leading-none">
          {countryFlag(sub.country)}
        </span>
      )}
      {sub.group_name && (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-xs bg-accent-soft text-accent border border-line" title="Группа">
          {sub.group_name}
        </span>
      )}
      {(sub.tags ?? []).slice(0, 4).map((tag) => (
        <span key={tag} className="inline-flex items-center px-1.5 py-0.5 rounded-md text-xs bg-info-soft text-info border border-line" title="Метка">
          {tag}
        </span>
      ))}
      {(sub.tags?.length ?? 0) > 4 && <span className="text-xs text-faint">+{(sub.tags?.length ?? 0) - 4}</span>}
    </span>
  );

  const selectionOf = (sub: Subscriber) => (
    <input
      type="checkbox"
      checked={selectedIds.has(sub.id)}
      onChange={() => toggleSelect(sub.id)}
      aria-label={`Выбрать «${sub.name}»`}
      className="h-4 w-4 shrink-0"
    />
  );

  const serversOf = (sub: Subscriber) => (
    <div className="flex flex-wrap items-center gap-1.5">
      {sub.servers && sub.servers.length > 0 ? (
        sub.servers.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs bg-paper border border-line text-ink">
            <ServerIcon className="w-3 h-3 text-ok" />
            <span>{s.name}</span>
          </span>
        ))
      ) : (
        <span className="text-xs text-faint italic">Нет доступа к нодам</span>
      )}
    </div>
  );

  const statusOf = (sub: Subscriber) =>
    sub.archived ? (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold bg-soft text-muted border border-line whitespace-nowrap">
        Архив
      </span>
    ) : !sub.enabled ? (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold bg-soft text-muted border border-line whitespace-nowrap">
        Отключен
      </span>
    ) : sub.suspended ? (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold bg-warn-soft text-warn border border-line whitespace-nowrap">
        {sub.expired ? 'Срок истёк' : 'Лимит исчерпан'}
      </span>
    ) : (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold bg-ok-soft text-ok border border-line whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-ok animate-pulse" />
        Активен
      </span>
    );

  const trafficOf = (sub: Subscriber) => (
    <div className="font-mono text-ink">
      <div className="flex items-center gap-3 whitespace-nowrap">
        <span className="flex items-center gap-1 text-ok" title="Получено пользователем">
          <ArrowDownRight className="w-3.5 h-3.5" />
          {formatBytes(sub.total_tx)}
        </span>
        <span className="flex items-center gap-1 text-info" title="Отправлено пользователем">
          <ArrowUpRight className="w-3.5 h-3.5" />
          {formatBytes(sub.total_rx)}
        </span>
      </div>
      {(sub.traffic_limit > 0 || sub.expire_at) && (
        <div className="text-xs text-faint mt-1 space-x-2">
          {sub.traffic_limit > 0 && <span>{formatBytes(sub.traffic_used)} из {formatBytes(sub.traffic_limit)}</span>}
          {sub.expire_at && <span>до {new Date(sub.expire_at).toLocaleDateString()}</span>}
        </div>
      )}
    </div>
  );

  /** Кнопки действий; touch — на телефоне крупнее (не меньше 40 px для пальца) */
  const actionsOf = (sub: Subscriber, touch = false) => {
    const icon = `${touch ? 'p-2.5' : 'p-1.5'} min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0`;
    return (
      <div className={`flex items-center gap-1.5 ${touch ? 'flex-wrap' : 'justify-end'}`}>
        <button
          onClick={() => onShowSubscription(sub)}
          className={`flex items-center gap-1 text-xs bg-ok-soft text-ok border border-line rounded-lg transition font-medium ${touch ? 'px-3.5 py-2.5 mr-auto' : 'px-2.5 py-1'}`}
          title="Ссылка подписки и QR-код"
        >
          <Link2 className="w-3.5 h-3.5" />
          <span>Подписка</span>
        </button>
        <button
          onClick={() => setDetailsId(sub.id)}
          className={`flex items-center gap-1 text-xs bg-info-soft text-info border border-line rounded-lg transition font-medium ${touch ? 'px-3.5 py-2.5' : 'px-2.5 py-1'}`}
          title="Карточка пользователя"
        >
          <IdCard className="w-3.5 h-3.5" />
          <span>Карточка</span>
        </button>
        <button onClick={() => void diagnose(sub)} title="Диагностика" aria-label={`Диагностика «${sub.name}»`} className={`${icon} text-muted hover:text-info rounded-lg btn-press border border-line`}>
          <Stethoscope className="w-4 h-4" />
        </button>
        <button onClick={() => onEditSubscriber(sub)} title="Настроить доступ к серверам" aria-label={`Настроить «${sub.name}»`} className={`${icon} text-muted hover:text-info hover:bg-soft rounded-lg transition border border-line`}>
          <Settings className="w-4 h-4" />
        </button>
        <button onClick={() => handleResetTraffic(sub)} title="Обнулить трафик" aria-label={`Обнулить трафик «${sub.name}»`} className={`${icon} text-muted hover:text-ok hover:bg-soft rounded-lg transition border border-line`}>
          <RotateCcw className="w-4 h-4" />
        </button>
        <button
          onClick={() => void handleArchive(sub)}
          title={sub.archived ? 'Разархивировать пользователя' : 'Архивировать пользователя'}
          aria-label={`${sub.archived ? 'Разархивировать' : 'Архивировать'} «${sub.name}»`}
          className={`${icon} rounded-lg transition border border-line ${sub.archived ? 'text-ok hover:text-ok hover:bg-soft' : 'text-muted hover:text-warn hover:bg-soft'}`}
        >
          {sub.archived ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
        </button>
        <button
          onClick={() => handleToggle(sub)}
          title={sub.enabled ? 'Отключить пользователя' : 'Включить пользователя'}
          aria-label={`${sub.enabled ? 'Отключить' : 'Включить'} «${sub.name}»`}
          className={`${icon} rounded-lg transition border border-line ${sub.enabled ? 'text-muted hover:text-warn hover:bg-soft' : 'text-warn hover:text-ok hover:bg-soft'}`}
        >
          <Power className="w-4 h-4" />
        </button>
        <button onClick={() => handleDelete(sub)} title="Удалить пользователя" aria-label={`Удалить «${sub.name}»`} className={`${icon} text-muted hover:text-bad hover:bg-soft rounded-lg transition border border-line`}>
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    );
  };

  const detailsSubscriber = detailsId === null ? null : subscribers.find((sub) => sub.id === detailsId) ?? null;

  return (
    <div className="bg-card border border-line rounded-2xl p-4 sm:p-6 shadow-pop space-y-5">
      <button ref={writeProbeRef} type="button" aria-hidden="true" tabIndex={-1} className="hidden" />
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-ink flex items-center gap-2">
            <span>Пользователи и подписки</span>
            <span className="text-xs font-mono text-muted bg-soft px-2 py-0.5 rounded-full border border-line">{subscribers.length}</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">Управление доступом к нодам и единые автообновляемые ссылки подписок</p>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="relative" data-guest-ok>
            <input
              type="search"
              placeholder="Поиск по имени, группе, меткам..."
              aria-label="Поиск пользователей"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(0); }}
              className="bg-paper border border-line rounded-xl pl-8 pr-3 py-2 sm:py-1.5 text-sm sm:text-xs text-ink placeholder-faint focus:outline-none focus:border-brand w-full lg:w-64 transition"
            />
            <Search className="w-3.5 h-3.5 text-faint absolute left-2.5 top-1/2 -translate-y-1/2" />
          </div>

          {groups.length > 0 && (
            <select
              data-guest-ok
              aria-label="Фильтр по группе"
              value={effectiveGroupFilter}
              onChange={(e) => { setGroupFilter(e.target.value); setPage(0); }}
              className="bg-paper border border-line rounded-xl px-3 py-2 sm:py-1.5 text-sm sm:text-xs text-ink focus:outline-none focus:border-brand transition"
            >
              <option value="">Все группы</option>
              {groups.map((group) => <option key={group} value={group}>{group}</option>)}
            </select>
          )}

          <div className="inline-flex rounded-lg bg-paper border border-line p-0.5" role="group" aria-label="Показ пользователей" data-guest-ok>
            <button
              type="button"
              aria-pressed={!archiveView}
              onClick={() => { setArchiveView(false); setPage(0); }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${!archiveView ? 'bg-brand text-on-accent' : 'text-muted hover:text-ink'}`}
            >
              Активные
            </button>
            <button
              type="button"
              aria-pressed={archiveView}
              onClick={() => { setArchiveView(true); setPage(0); }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${archiveView ? 'bg-brand text-on-accent' : 'text-muted hover:text-ink'}`}
            >
              Архив ({archiveCount})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!writeLocked && (
              <button
                type="button"
                onClick={() => setTariffsOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 bg-soft border border-line text-ink font-medium text-xs px-3 py-1.5 rounded-lg transition btn-press"
              >
                <Tags className="w-4 h-4 text-info" />
                <span>Тарифы</span>
              </button>
            )}
            {!writeLocked && (
              <button
                type="button"
                aria-busy={exporting}
                onClick={() => { if (!exporting) void exportCsv(); }}
                className="inline-flex items-center justify-center gap-1.5 bg-soft border border-line text-ink font-medium text-xs px-3 py-1.5 rounded-lg transition btn-press"
              >
                <Download className="w-4 h-4 text-ok" />
                <span>{exporting ? 'Выгрузка…' : 'Экспорт CSV'}</span>
              </button>
            )}
            <button
              onClick={onAddSubscriber}
              className="hidden sm:flex items-center justify-center gap-1.5 bg-brand text-on-accent font-bold text-xs px-3.5 py-1.5 rounded-lg transition btn-press"
            >
              <Plus className="w-4 h-4" />
              <span>Новый пользователь</span>
            </button>
          </div>
        </div>
      </div>

      {selectedIds.size > 0 && (
        <div className="bg-paper border border-line rounded-xl p-3 flex flex-col xl:flex-row xl:items-center gap-3" aria-label="Массовое продление">
          <div className="flex items-center gap-2 text-xs font-medium text-ink">
            <ListChecks className="w-4 h-4 text-info" />
            Выбрано: {selectedIds.size}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              aria-pressed={!bulkTariffId && bulkDays === 30}
              onClick={() => { setBulkDays(30); setBulkTariffId(''); }}
              className={`px-3 py-1.5 rounded-lg border transition btn-press ${!bulkTariffId && bulkDays === 30 ? 'bg-brand text-on-accent border-brand' : 'bg-card border-line text-muted hover:text-ink'}`}
            >
              +30 дн
            </button>
            <button
              type="button"
              aria-pressed={!bulkTariffId && bulkDays === 90}
              onClick={() => { setBulkDays(90); setBulkTariffId(''); }}
              className={`px-3 py-1.5 rounded-lg border transition btn-press ${!bulkTariffId && bulkDays === 90 ? 'bg-brand text-on-accent border-brand' : 'bg-card border-line text-muted hover:text-ink'}`}
            >
              +90 дн
            </button>
            <select
              aria-label="Тариф для массового продления"
              value={bulkTariffId}
              onChange={(e) => setBulkTariffId(e.target.value)}
              className="bg-card border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-brand"
            >
              <option value="">Без тарифа</option>
              {tariffs.map((tariff) => (
                <option key={tariff.id} value={tariff.id}>
                  {tariff.name} · {tariff.days === null ? 'бессрочно' : `${tariff.days} дн`} · {tariff.traffic_limit ? formatBytes(tariff.traffic_limit) : 'безлимит'}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-muted">
              <input type="checkbox" checked={bulkResetTraffic} onChange={(e) => setBulkResetTraffic(e.target.checked)} className="h-3.5 w-3.5" />
              обнулить трафик
            </label>
            <label className="inline-flex items-center gap-1.5 text-muted">
              <input type="checkbox" checked={bulkUnarchive} onChange={(e) => setBulkUnarchive(e.target.checked)} className="h-3.5 w-3.5" />
              разархивировать
            </label>
          </div>
          <div className="flex items-center gap-2 xl:ml-auto">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void applyBulk()}
              className="bg-brand text-on-accent font-bold text-xs px-3.5 py-1.5 rounded-lg transition btn-press disabled:opacity-50"
            >
              {bulkBusy ? 'Применение…' : 'Применить'}
            </button>
            <button type="button" onClick={() => setSelectedIds(new Set())} className="text-xs text-muted hover:text-ink transition px-2 py-1.5">
              Снять выбор
            </button>
          </div>
        </div>
      )}

      {pages > 1 && <div data-guest-ok className="flex items-center gap-3 text-xs text-muted">
        <button className="min-h-10 btn-press rounded-lg px-3 border border-line" disabled={!current} onClick={() => setPage(current - 1)}>Назад</button>
        <span>{current + 1} / {pages}</span>
        <button className="min-h-10 btn-press rounded-lg px-3 border border-line" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>Далее</button>
      </div>}
      {filteredSubscribers.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-line rounded-xl">
          <Users className="w-10 h-10 text-faint mx-auto mb-2" />
          <p className="text-sm font-medium text-muted">
            {subscribers.length ? (archiveView ? 'В архиве никого не найдено' : 'Никого не найдено') : 'Нет созданных пользователей'}
          </p>
          {!subscribers.length && (
            <p className="text-xs text-faint mt-1">Нажмите «+», чтобы настроить доступ к серверам и создать ссылку подписки</p>
          )}
        </div>
      ) : (
        <>
          {/* Телефон: карточки */}
          <ul className="md:hidden space-y-3" aria-label="Пользователи">
            {shown.map((sub) => (
              <li key={sub.id} className="bg-paper border border-line rounded-xl p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="pt-1">{selectionOf(sub)}</div>
                    <div className="font-medium text-ink text-sm min-w-0">{nameOf(sub)}</div>
                  </div>
                  {statusOf(sub)}
                </div>
                {serversOf(sub)}
                <div className="text-xs">{trafficOf(sub)}</div>
                {actionsOf(sub, true)}
              </li>
            ))}
          </ul>

          {/* Широкий экран: таблица */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th className="pb-3 pr-2 font-medium w-8">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleVisible}
                      aria-label="Выбрать всех на странице"
                      className="h-4 w-4 align-middle"
                    />
                  </th>
                  <th className="pb-3 font-medium">Пользователь</th>
                  <th className="pb-3 font-medium">Доступные ноды (серверы)</th>
                  <th className="pb-3 font-medium">Статус</th>
                  <th className="pb-3 font-medium">Суммарный трафик</th>
                  <th className="pb-3 font-medium text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((sub) => (
                  <tr key={sub.id} className="hover:bg-soft transition">
                    <td className="py-3 pr-2 align-top">{selectionOf(sub)}</td>
                    <td className="py-3 pr-3 font-medium text-ink">{nameOf(sub)}</td>
                    <td className="py-3 pr-3">{serversOf(sub)}</td>
                    <td className="py-3 pr-3">{statusOf(sub)}</td>
                    <td className="py-3 pr-3">{trafficOf(sub)}</td>
                    <td className="py-3 text-right">{actionsOf(sub)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tariffsOpen && (
        <SubscriberTariffsModal
          onClose={() => setTariffsOpen(false)}
          onChanged={setTariffs}
        />
      )}
      {detailsSubscriber && (
        <SubscriberDetailsModal
          key={detailsSubscriber.id}
          subscriber={detailsSubscriber}
          onClose={() => setDetailsId(null)}
          onUpdated={onSubscriberUpdated}
        />
      )}
    </div>
  );
};
