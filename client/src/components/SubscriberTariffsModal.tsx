import React, { useCallback, useEffect, useId, useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import type { SubscriberTariff } from '../types';
import { api } from '../api';
import { GIB } from '../utils';
import { ModalShell } from './ui/Modal';
import { useFeedback } from './ui/feedback-context';

interface SubscriberTariffsModalProps {
  onClose: () => void;
  onChanged?: (tariffs: SubscriberTariff[]) => void;
}

const emptyForm = { name: '', days: '', trafficGb: '', description: '', sortOrder: '0' };

function tariffSummary(tariff: SubscriberTariff): string {
  const days = tariff.days === null ? 'бессрочно' : `${tariff.days} дн`;
  const traffic = tariff.traffic_limit > 0 ? `${+(tariff.traffic_limit / GIB).toFixed(1)} ГБ` : 'безлимит';
  return `${days} · ${traffic}`;
}

export const SubscriberTariffsModal: React.FC<SubscriberTariffsModalProps> = ({ onClose, onChanged }) => {
  const { toast, confirm } = useFeedback();
  const [tariffs, setTariffs] = useState<SubscriberTariff[]>([]);
  const [trash, setTrash] = useState<(SubscriberTariff & { deleted_at: string })[] | null>(null);
  const [names, setNames] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<SubscriberTariff | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const daysId = useId();
  const trafficId = useId();
  const descriptionId = useId();
  const sortId = useId();

  const applyList = useCallback((items: SubscriberTariff[]) => {
    const sorted = [...items].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    setTariffs(sorted);
    onChanged?.(sorted);
  }, [onChanged]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => api.getSubscriberTariffs())
      .then((items) => { if (!cancelled) applyList(Array.isArray(items) ? items : []); })
      .catch((err: unknown) => toast(err instanceof Error ? err.message : 'Ошибка загрузки тарифов', 'error'))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [applyList, toast]);

  const resetForm = () => {
    setEditing(null);
    setForm(emptyForm);
    setError(null);
  };

  const startEdit = (tariff: SubscriberTariff) => {
    setEditing(tariff);
    setForm({
      name: tariff.name,
      days: tariff.days === null ? '' : String(tariff.days),
      trafficGb: tariff.traffic_limit > 0 ? String(+(tariff.traffic_limit / GIB).toFixed(2)) : '',
      description: tariff.description,
      sortOrder: String(tariff.sort_order),
    });
    setError(null);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const days = form.days.trim() ? Number(form.days) : null;
    const trafficGb = form.trafficGb.trim() ? Number(form.trafficGb.replace(',', '.')) : 0;
    const sortOrder = form.sortOrder.trim() ? Number(form.sortOrder) : 0;
    if (!form.name.trim()) {
      setError('Введите название тарифа');
      return;
    }
    if (days !== null && (!Number.isInteger(days) || days <= 0)) {
      setError('Срок должен быть целым числом дней или пустым для бессрочного тарифа');
      return;
    }
    if (!Number.isFinite(trafficGb) || trafficGb < 0 || !Number.isInteger(sortOrder)) {
      setError('Проверьте лимит трафика и порядок сортировки');
      return;
    }
    const payload = {
      name: form.name.trim(),
      days,
      traffic_limit: Math.round(trafficGb * GIB),
      description: form.description.trim(),
      sort_order: sortOrder,
    };
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        const updated = await api.updateSubscriberTariff(editing.id, payload);
        applyList(tariffs.map((item) => item.id === updated.id ? updated : item));
        toast('Тариф обновлён', 'success');
      } else {
        applyList([...tariffs, await api.createSubscriberTariff(payload)]);
        toast('Тариф создан', 'success');
      }
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения тарифа');
    } finally {
      setSaving(false);
    }
  };

  const toggleTrash = async () => {
    if (trash) { setTrash(null); return; }
    setSaving(true);
    try { setTrash(await api.getTariffTrash()); }
    catch (err) { toast(err instanceof Error ? err.message : 'Ошибка загрузки корзины', 'error'); }
    finally { setSaving(false); }
  };

  const restore = async (item: SubscriberTariff) => {
    setSaving(true);
    try {
      const restored = await api.restoreTariff(item.id, names[item.id] ?? item.name);
      applyList([...tariffs, restored]);
      setTrash(current => current?.filter(row => row.id !== item.id) ?? null);
      toast('Шаблон восстановлен. Лимиты пользователей сохранены', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка восстановления', 'error');
    } finally { setSaving(false); }
  };

  const remove = async (tariff: SubscriberTariff) => {
    if (!(await confirm({ message: `Удалить тарифный шаблон «${tariff.name}»? Лимиты пользователей сохранятся. Шаблон можно восстановить в течение 30 дней.`, danger: true, confirmLabel: 'Удалить' }))) return;
    try {
      setSaving(true);
      await api.deleteSubscriberTariff(tariff.id);
      setTrash(null);
      applyList(tariffs.filter((item) => item.id !== tariff.id));
      if (editing?.id === tariff.id) resetForm();
      toast('Тариф удалён', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка удаления тарифа', 'error');
    } finally { setSaving(false); }
  };

  return (
    <ModalShell label="Тарифные шаблоны" onClose={onClose}>
      <div className="bg-card border border-line rounded-2xl w-full max-w-3xl shadow-pop overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-line">
          <div>
            <h2 className="text-base font-semibold text-ink">Тарифные шаблоны</h2>
            <p className="text-xs text-muted mt-0.5">Быстрое заполнение срока и лимита трафика пользователей</p>
          </div>
          <button onClick={onClose} aria-label="Закрыть" className="text-muted hover:text-ink transition p-1 rounded-lg hover:bg-soft border border-line">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid md:grid-cols-[1fr_320px] gap-0 overflow-y-auto">
          <div className="p-5 border-b md:border-b-0 md:border-r border-line">
            {loading ? (
              <p className="text-xs text-muted py-8 text-center">Загрузка тарифов…</p>
            ) : tariffs.length === 0 ? (
              <div className="text-center py-8 border border-dashed border-line rounded-xl">
                <p className="text-sm font-medium text-muted">Тарифов пока нет</p>
                <p className="text-xs text-faint mt-1">Создайте первый шаблон в форме справа</p>
              </div>
            ) : (
              <ul className="space-y-2.5" aria-label="Тарифные шаблоны">
                {tariffs.map((tariff) => (
                  <li key={tariff.id} className="bg-paper border border-line rounded-xl p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink truncate">{tariff.name}</p>
                        <p className="text-xs font-mono text-muted mt-1">{tariffSummary(tariff)}</p>
                        {tariff.description && <p className="text-xs text-muted mt-2 whitespace-pre-line break-words">{tariff.description}</p>}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button type="button" onClick={() => startEdit(tariff)} aria-label={`Изменить тариф «${tariff.name}»`} className="min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 p-2 inline-flex items-center justify-center text-muted hover:text-info rounded-lg border border-line btn-press">
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button type="button" disabled={saving} onClick={() => void remove(tariff)} aria-label={`Удалить тариф «${tariff.name}»`} className="min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 p-2 inline-flex items-center justify-center text-muted hover:text-bad rounded-lg border border-line btn-press">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" disabled={saving || loading} onClick={() => void toggleTrash()} aria-expanded={!!trash}
              className="mt-4 rounded-lg border border-line px-3 py-2 text-sm btn-press">Корзина за 30 дней</button>
            {trash && <div className="mt-3 space-y-3">
              <p className="text-xs text-muted">{trash.length ? 'Шаблон вернётся без привязки к пользователям. Если название занято, измените его.' : 'Корзина пуста'}</p>
              {trash.map(row => <div key={row.id} className="space-y-2 border-t border-line pt-3">
                <p className="font-mono text-xs text-muted">{new Date(row.deleted_at).toLocaleDateString('ru-RU')} · {tariffSummary(row)}</p>
                <input aria-label={`Название для восстановления «${row.name}»`} maxLength={64} value={names[row.id] ?? row.name}
                  onChange={e => setNames({ ...names, [row.id]: e.target.value })} className="w-full rounded-lg border border-line bg-paper p-2 text-sm" />
                <button type="button" disabled={saving} onClick={() => void restore(row)}
                  className="rounded-lg border border-line px-3 py-2 text-sm btn-press">Восстановить</button>
              </div>)}
            </div>}
          </div>

          <form onSubmit={submit} className="p-5 space-y-4 bg-paper/40">
            <div>
              <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
                <Plus className="w-4 h-4 text-ok" />
                {editing ? `Изменить «${editing.name}»` : 'Новый тариф'}
              </h3>
              <p className="text-xs text-faint mt-1">Оставьте срок и лимит пустыми, чтобы снять ограничения.</p>
            </div>
            {error && <div role="alert" className="p-3 bg-bad-soft border border-line rounded-xl text-bad text-xs">{error}</div>}
            <div>
              <label htmlFor={nameId} className="block text-xs font-medium text-muted mb-1.5">Название</label>
              <input id={nameId} required maxLength={64} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Базовый 30 дней" className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={daysId} className="block text-xs font-medium text-muted mb-1.5">Срок, дней</label>
                <input id={daysId} type="number" min="1" step="1" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} placeholder="бессрочно" className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm" />
              </div>
              <div>
                <label htmlFor={trafficId} className="block text-xs font-medium text-muted mb-1.5">Лимит, ГБ</label>
                <input id={trafficId} type="number" min="0" step="0.1" value={form.trafficGb} onChange={(e) => setForm({ ...form, trafficGb: e.target.value })} placeholder="безлимит" className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm" />
              </div>
            </div>
            <div>
              <label htmlFor={descriptionId} className="block text-xs font-medium text-muted mb-1.5">Описание</label>
              <textarea id={descriptionId} rows={3} maxLength={200} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Краткая подсказка для администратора" className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm resize-y" />
            </div>
            <div>
              <label htmlFor={sortId} className="block text-xs font-medium text-muted mb-1.5">Порядок сортировки</label>
              <input id={sortId} type="number" step="1" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} className="w-full bg-paper border border-line rounded-xl px-3.5 py-2.5 text-ink focus:outline-none focus:border-brand transition text-sm" />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
              {editing && (
                <button type="button" onClick={resetForm} className="px-4 py-2 text-sm text-muted hover:text-ink transition">
                  Отменить правку
                </button>
              )}
              <button type="submit" disabled={saving} className="bg-brand text-on-accent font-bold text-sm px-5 py-2.5 rounded-lg transition btn-press disabled:opacity-50">
                {saving ? 'Сохранение…' : editing ? 'Сохранить тариф' : 'Создать тариф'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </ModalShell>
  );
};
