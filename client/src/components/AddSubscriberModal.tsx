import React, { useState, useEffect, useId } from 'react';
import { X, UserPlus, Server as ServerIcon, Shield } from 'lucide-react';
import type { Server, Subscriber, SubscriberTariff } from '../types';
import { api } from '../api';
import { GIB } from '../utils';
import { CountrySelect } from './CountrySelect';
import { ModalShell } from './ui/Modal';

function toDateInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function localDateInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

interface AddSubscriberModalProps {
  isOpen: boolean;
  servers: Server[];
  editingSubscriber: Subscriber | null;
  tariffs?: SubscriberTariff[];
  onClose: () => void;
  onSaved: (subscriber: Subscriber) => void;
}

function parseTags(value: string): string[] {
  return [...new Set(value.split(',').map((tag) => tag.trim()).filter(Boolean))];
}

export const AddSubscriberModal: React.FC<AddSubscriberModalProps> = ({
  isOpen,
  servers,
  editingSubscriber,
  tariffs: initialTariffs,
  onClose,
  onSaved,
}) => {
  const [name, setName] = useState('');
  const [selectedServerIds, setSelectedServerIds] = useState<number[]>([]);
  const [limitGb, setLimitGb] = useState('');
  const [expireDate, setExpireDate] = useState('');
  const [country, setCountry] = useState('');
  const [groupName, setGroupName] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [notes, setNotes] = useState('');
  const [tariffId, setTariffId] = useState<number | null>(null);
  const [tariffs, setTariffs] = useState<SubscriberTariff[]>(initialTariffs ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const limitId = useId();
  const expireId = useId();
  const nodesId = useId();
  const groupId = useId();
  const tagsId = useId();
  const notesId = useId();

  // Форма заполняется только при открытии: периодический опрос серверов не должен затирать ввод
  useEffect(() => {
    if (!isOpen) return;
    if (editingSubscriber) {
      setName(editingSubscriber.name);
      setSelectedServerIds(editingSubscriber.server_ids || []);
      setLimitGb(editingSubscriber.traffic_limit ? String(+(editingSubscriber.traffic_limit / GIB).toFixed(2)) : '');
      setExpireDate(toDateInput(editingSubscriber.expire_at));
      setCountry(editingSubscriber.country ?? '');
      setGroupName(editingSubscriber.group_name ?? '');
      setTagsInput((editingSubscriber.tags ?? []).join(', '));
      setNotes(editingSubscriber.notes ?? '');
      setTariffId(editingSubscriber.tariff_id ?? null);
    } else {
      setName('');
      // By default select all online servers
      setSelectedServerIds(servers.filter((s) => s.status === 'online').map((s) => s.id));
      setLimitGb('');
      setExpireDate('');
      setCountry('');
      setGroupName('');
      setTagsInput('');
      setNotes('');
      setTariffId(null);
    }
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, editingSubscriber?.id]);

  useEffect(() => {
    if (!isOpen) return;
    if (initialTariffs) {
      setTariffs(initialTariffs);
      return;
    }
    if (typeof api.getSubscriberTariffs !== 'function') return;
    let cancelled = false;
    void Promise.resolve().then(() => api.getSubscriberTariffs())
      .then((items) => { if (!cancelled) setTariffs(Array.isArray(items) ? items : []); })
      .catch(() => { if (!cancelled) setTariffs([]); });
    return () => { cancelled = true; };
  }, [isOpen, initialTariffs]);

  if (!isOpen) return null;

  const toggleServer = (serverId: number) => {
    setSelectedServerIds((prev) =>
      prev.includes(serverId) ? prev.filter((id) => id !== serverId) : [...prev, serverId]
    );
  };

  const selectAll = () => {
    setSelectedServerIds(servers.map((s) => s.id));
  };

  const deselectAll = () => {
    setSelectedServerIds([]);
  };

  const applyTariff = (tariff: SubscriberTariff) => {
    setTariffId(tariff.id);
    setLimitGb(tariff.traffic_limit > 0 ? String(+(tariff.traffic_limit / GIB).toFixed(2)) : '');
    if (tariff.days === null) {
      setExpireDate('');
      return;
    }
    const until = new Date();
    until.setDate(until.getDate() + tariff.days);
    setExpireDate(localDateInput(until));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const limit = limitGb.trim() ? Math.round(parseFloat(limitGb.replace(',', '.')) * GIB) : 0;
    if (!Number.isFinite(limit) || limit < 0) {
      setError('Лимит трафика должен быть положительным числом (ГБ)');
      return;
    }
    // Дата окончания — конец выбранного дня по местному времени
    const expireAt = expireDate ? new Date(`${expireDate}T23:59:59`).toISOString() : null;

    setError(null);
    setLoading(true);

    try {
      const payload = {
        name: name.trim(),
        server_ids: selectedServerIds,
        traffic_limit: limit,
        expire_at: expireAt,
        country: country || null,
        group_name: groupName.trim() || null,
        tags: parseTags(tagsInput),
        notes: notes.trim(),
        tariff_id: tariffId,
      };
      if (editingSubscriber) {
        onSaved(await api.updateSubscriber(editingSubscriber.id, payload));
      } else {
        onSaved(await api.createSubscriber(payload));
      }
      onClose();
    } catch (err: any) {
      setError(err.message || 'Ошибка сохранения пользователя');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ModalShell label="Пользователь" onClose={onClose}>
      <div className="bg-card border border-line rounded-2xl w-full max-w-lg shadow-pop overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-line bg-card">
          <div className="flex items-center gap-2.5">
            <UserPlus className="w-5 h-5 text-ok" />
            <div>
              <h2 className="text-base font-semibold text-ink">
                {editingSubscriber ? 'Редактировать пользователя' : 'Новый пользователь (Подписка)'}
              </h2>
              <p className="text-xs text-muted">
                {editingSubscriber ? editingSubscriber.name : 'Мультисерверная подписка AmneziaWG (Incy)'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Закрыть"
            className="text-muted hover:text-ink transition p-1 rounded-lg hover:bg-soft border border-line"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto">
          {error && (
            <div role="alert" className="p-3 bg-bad-soft border border-line rounded-xl text-bad text-xs">
              {error}
            </div>
          )}

          <div>
            <label htmlFor={nameId} className="block text-xs font-medium text-muted mb-1.5">
              Имя пользователя / Клиента
            </label>
            <input
              id={nameId}
              type="text"
              required
              maxLength={64}
              autoFocus
              placeholder="например: Иван, Alex-iOS, Client-01"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={limitId} className="block text-xs font-medium text-muted mb-1.5">Лимит трафика, ГБ</label>
              <input
                id={limitId}
                type="number"
                min="0"
                step="0.1"
                placeholder="без лимита"
                value={limitGb}
                onChange={(e) => setLimitGb(e.target.value)}
                className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm"
              />
            </div>
            <div>
              <label htmlFor={expireId} className="block text-xs font-medium text-muted mb-1.5">Действует до</label>
              <input
                id={expireId}
                type="date"
                value={expireDate}
                onChange={(e) => setExpireDate(e.target.value)}
                className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink focus:outline-none focus:border-brand transition text-sm"
              />
            </div>
          </div>

          {tariffs.length > 0 && (
            <div>
              <span className="block text-xs font-medium text-muted mb-1.5">Тарифный шаблон</span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Тарифные шаблоны">
                {tariffs.map((tariff) => (
                  <button
                    key={tariff.id}
                    type="button"
                    aria-pressed={tariffId === tariff.id}
                    onClick={() => applyTariff(tariff)}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium transition btn-press ${
                      tariffId === tariff.id
                        ? 'bg-brand text-on-accent border-brand'
                        : 'bg-paper border-line text-ink hover:bg-soft'
                    }`}
                    title={tariff.description || tariff.name}
                  >
                    {tariff.name}
                    <span className={tariffId === tariff.id ? 'text-on-accent/80' : 'text-faint'}>
                      {' · '}{tariff.days === null ? 'бессрочно' : `${tariff.days} дн`}{' · '}{tariff.traffic_limit ? `${+(tariff.traffic_limit / GIB).toFixed(1)} ГБ` : 'безлимит'}
                    </span>
                  </button>
                ))}
              </div>
              <p className="text-xs text-faint mt-1">Шаблон подставит срок и лимит; перед сохранением их можно изменить.</p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={groupId} className="block text-xs font-medium text-muted mb-1.5">Группа</label>
              <input
                id={groupId}
                type="text"
                maxLength={64}
                placeholder="например: Семья, Клиенты, VIP"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm"
              />
            </div>
            <div>
              <label htmlFor={tagsId} className="block text-xs font-medium text-muted mb-1.5">Метки (через запятую)</label>
              <input
                id={tagsId}
                type="text"
                placeholder="оплачен, ios, офис"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm"
              />
            </div>
          </div>

          <div>
            <label htmlFor={notesId} className="block text-xs font-medium text-muted mb-1.5">Заметки</label>
            <textarea
              id={notesId}
              rows={3}
              maxLength={2000}
              placeholder="Внутренний комментарий: оплата, контакт, особенности доступа"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm resize-y"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-muted mb-1.5">Страна пользователя</span>
            <CountrySelect
              value={country}
              onChange={setCountry}
              emptyLabel="Не задана"
              label="Страна пользователя"
              className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink focus:outline-none focus:border-brand transition text-sm"
            />
            <p className="text-xs text-faint mt-1">
              Если нода недоступна из этой страны, а у ноды есть мост в ней, подписка выдаст адрес моста (раздел «Мосты»).
            </p>
          </div>

          {/* Node Selection Checkboxes */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span id={`${nodesId}-label`} className="text-xs font-medium text-ink flex items-center gap-1.5">
                <ServerIcon className="w-3.5 h-3.5 text-ok" />
                <span>Доступные ноды (серверы):</span>
              </span>

              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAll}
                  className="text-ok hover:text-ok transition"
                >
                  Выбрать все
                </button>
                <span className="text-faint">&bull;</span>
                <button
                  type="button"
                  onClick={deselectAll}
                  className="text-faint hover:text-muted transition"
                >
                  Снять все
                </button>
              </div>
            </div>

            {servers.length === 0 ? (
              <div className="p-4 bg-paper border border-dashed border-line rounded-2xl text-center text-xs text-faint">
                Нет добавленных серверов. Сначала добавьте хотя бы один сервер AmneziaWG.
              </div>
            ) : (
              <div role="group" aria-labelledby={`${nodesId}-label`} className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {servers.map((s) => {
                  const isChecked = selectedServerIds.includes(s.id);
                  const isOnline = s.status === 'online';
                  const serverNameId = `${nodesId}-server-${s.id}-name`;

                  return (
                    <label
                      key={s.id}
                      className={`flex items-center justify-between gap-3 p-3 rounded-2xl border cursor-pointer transition select-none ${
                        isChecked
                          ? 'bg-soft border-line text-ink'
                          : 'bg-paper border-line text-muted hover:bg-card'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleServer(s.id)}
                        aria-labelledby={serverNameId}
                        className="h-4 w-4 shrink-0"
                      />
                      <span className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="min-w-0">
                          <span className="flex items-center gap-2">
                            <span id={serverNameId} className="text-xs font-semibold text-ink">{s.name}</span>
                            <span
                              title={isOnline ? 'В сети' : 'Не в сети'}
                              className={`w-1.5 h-1.5 rounded-full ${
                                isOnline ? 'bg-ok' : 'bg-faint'
                              }`}
                            />
                          </span>
                          <span className="block text-xs font-mono text-faint">
                            {s.host}:{s.awg_port}
                            {s.remote_panel_name && <span className="font-sans text-warn"> · партнёр: {s.remote_panel_name}</span>}
                          </span>
                        </span>
                      </span>

                      <span className="flex items-center gap-1.5 text-xs font-mono text-faint">
                        <Shield className="w-3 h-3 text-ok" />
                        <span>AWG</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <p className="text-xs text-faint mt-2">
              * Пользователь получит единую ссылку подписки. Все выбранные ноды появятся у него в Incy автоматически.
            </p>
          </div>

          {/* Submit */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-line">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-muted hover:text-ink transition"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={loading}
              className="bg-brand hover:bg-brand disabled:opacity-50 text-on-accent font-bold text-sm px-5 py-2.5 rounded-lg transition btn-press hover:text-on-accent"
            >
              {loading ? 'Сохранение...' : editingSubscriber ? 'Обновить доступ' : 'Создать подписку'}
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};
