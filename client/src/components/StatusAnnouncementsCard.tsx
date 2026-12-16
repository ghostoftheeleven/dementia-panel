import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, Megaphone, Pencil, Plus, Power, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { StatusAnnouncement } from '../types';
import { parseServerDate } from '../utils';
import { useFeedback } from './ui/feedback-context';

const inputClass = 'w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink focus:outline-none focus:border-brand transition';

const KIND_LABEL: Record<StatusAnnouncement['kind'], string> = {
  announcement: 'Объявление',
  maintenance: 'Плановые работы',
};

const SEVERITY_LABEL: Record<StatusAnnouncement['severity'], string> = {
  info: 'Инфо',
  warn: 'Предупреждение',
  bad: 'Инцидент',
};

const SEVERITY_CLASS: Record<StatusAnnouncement['severity'], string> = {
  info: 'bg-info-soft text-info',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
};

interface AnnouncementFormState {
  kind: StatusAnnouncement['kind'];
  severity: StatusAnnouncement['severity'];
  title: string;
  body: string;
  starts_at: string;
  ends_at: string;
}

const EMPTY_FORM: AnnouncementFormState = {
  kind: 'announcement',
  severity: 'info',
  title: '',
  body: '',
  starts_at: '',
  ends_at: '',
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

function toDateTimeInput(value: string | null): string {
  if (!value) return '';
  const date = parseServerDate(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function fromDateTimeInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = parseServerDate(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Объявления и плановые работы, которые видны посетителям публичной статус-страницы */
export const StatusAnnouncementsCard: React.FC = () => {
  const { toast, confirm } = useFeedback();
  const [items, setItems] = useState<StatusAnnouncement[]>([]);
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<StatusAnnouncement | null>(null);
  const [form, setForm] = useState<AnnouncementFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const mountedRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const data = await api.getStatusAnnouncements();
      if (mountedRef.current) setItems(data);
    } catch (err) {
      if (mountedRef.current) toast(err instanceof Error ? err.message : 'Не удалось загрузить объявления', 'error');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    mountedRef.current = true;
    void Promise.resolve().then(() => { if (mountedRef.current) void load(); });
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (item: StatusAnnouncement) => {
    setEditing(item);
    setForm({
      kind: item.kind,
      severity: item.severity,
      title: item.title,
      body: item.body,
      starts_at: toDateTimeInput(item.starts_at),
      ends_at: toDateTimeInput(item.ends_at),
    });
    setFormError(null);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditing(null);
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const title = form.title.trim();
    const body = form.body.trim();
    if (!title) {
      setFormError('Укажите заголовок');
      return;
    }
    if (!body) {
      setFormError('Напишите текст объявления');
      return;
    }

    let startsAt: string | null = null;
    let endsAt: string | null = null;
    if (form.kind === 'maintenance') {
      startsAt = fromDateTimeInput(form.starts_at);
      endsAt = fromDateTimeInput(form.ends_at);
      if (!startsAt || !endsAt) {
        setFormError('Для плановых работ укажите начало и окончание');
        return;
      }
      if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
        setFormError('Окончание должно быть позже начала');
        return;
      }
    }

    setSaving(true);
    try {
      const payload = {
        kind: form.kind,
        severity: form.severity,
        title,
        body,
        starts_at: startsAt,
        ends_at: endsAt,
      };
      if (editing) {
        const updated = await api.updateStatusAnnouncement(editing.id, payload);
        setItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        toast('Объявление обновлено', 'success');
      } else {
        const created = await api.createStatusAnnouncement({ ...payload, active: true });
        setItems((prev) => [created, ...prev]);
        toast(form.kind === 'maintenance' ? 'Плановые работы опубликованы' : 'Объявление опубликовано', 'success');
      }
      closeForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Не удалось сохранить объявление');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: StatusAnnouncement) => {
    setBusyId(item.id);
    try {
      const updated = await api.updateStatusAnnouncement(item.id, { active: !item.active });
      setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
      toast(updated.active ? 'Запись снова видна на статус-странице' : 'Запись скрыта со статус-страницы', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось изменить видимость', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: StatusAnnouncement) => {
    const ok = await confirm({
      title: `Удалить «${item.title}»?`,
      message: 'Запись исчезнет из публичной статус-страницы без возможности восстановления.',
      confirmLabel: 'Удалить',
      danger: true,
    });
    if (!ok) return;
    setBusyId(item.id);
    try {
      await api.deleteStatusAnnouncement(item.id);
      setItems((prev) => prev.filter((entry) => entry.id !== item.id));
      toast('Запись удалена', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось удалить запись', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="bg-card border border-line rounded-xl p-4 space-y-4" aria-labelledby="status-announcements-title">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Megaphone className="w-4 h-4 text-warn mt-0.5 shrink-0" />
          <div>
            <h3 id="status-announcements-title" className="text-xs font-medium text-ink">Объявления и плановые работы</h3>
            <p className="text-xs text-muted mt-0.5">
              Показываются на публичной статус-странице поверх списка компонентов.
            </p>
          </div>
        </div>
        {!formOpen && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3 py-1.5 rounded-lg btn-press shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Добавить</span>
          </button>
        )}
      </div>

      {formOpen && (
        <form noValidate onSubmit={handleSubmit} className="rounded-xl border border-line bg-paper p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-medium text-ink">{editing ? 'Редактировать запись' : 'Новая запись'}</div>
            <button
              type="button"
              onClick={closeForm}
              aria-label="Закрыть форму"
              className="min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-2 rounded-lg text-muted hover:text-ink hover:bg-soft btn-press"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="announcement-kind" className="block text-xs text-muted mb-1">Тип</label>
              <select
                id="announcement-kind"
                value={form.kind}
                onChange={(e) => {
                  const kind = e.target.value as StatusAnnouncement['kind'];
                  setForm({ ...form, kind, starts_at: kind === 'maintenance' ? form.starts_at : '', ends_at: kind === 'maintenance' ? form.ends_at : '' });
                }}
                className={inputClass}
              >
                <option value="announcement">Объявление</option>
                <option value="maintenance">Плановые работы</option>
              </select>
            </div>
            <div>
              <label htmlFor="announcement-severity" className="block text-xs text-muted mb-1">Важность</label>
              <select
                id="announcement-severity"
                value={form.severity}
                onChange={(e) => setForm({ ...form, severity: e.target.value as StatusAnnouncement['severity'] })}
                className={inputClass}
              >
                <option value="info">Инфо</option>
                <option value="warn">Предупреждение</option>
                <option value="bad">Инцидент</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="announcement-title" className="block text-xs text-muted mb-1">Заголовок</label>
            <input
              id="announcement-title"
              type="text"
              maxLength={160}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Например: работы на нодах в ночь с пятницы"
              className={inputClass}
              required
            />
          </div>

          <div>
            <label htmlFor="announcement-body" className="block text-xs text-muted mb-1">Текст</label>
            <textarea
              id="announcement-body"
              rows={3}
              maxLength={2000}
              value={form.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
              placeholder="Что изменится для пользователей и когда всё вернётся в норму"
              className={`${inputClass} resize-y min-h-20`}
              required
            />
          </div>

          {form.kind === 'maintenance' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="announcement-starts-at" className="block text-xs text-muted mb-1">Начало (локальное время)</label>
                <input
                  id="announcement-starts-at"
                  type="datetime-local"
                  step={60}
                  value={form.starts_at}
                  onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
                  className={`${inputClass} font-mono`}
                  required
                />
              </div>
              <div>
                <label htmlFor="announcement-ends-at" className="block text-xs text-muted mb-1">Окончание (локальное время)</label>
                <input
                  id="announcement-ends-at"
                  type="datetime-local"
                  step={60}
                  value={form.ends_at}
                  onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
                  className={`${inputClass} font-mono`}
                  required
                />
              </div>
            </div>
          )}

          {formError && <div role="alert" className="text-xs text-bad bg-bad-soft border border-line rounded-lg px-3 py-2">{formError}</div>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={closeForm}
              className="px-3.5 py-2 rounded-lg text-xs font-medium bg-soft border border-line text-ink btn-press"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-brand text-on-accent btn-press disabled:opacity-50"
            >
              {saving ? 'Сохранение…' : editing ? 'Сохранить' : 'Опубликовать'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="text-xs text-muted">Загрузка объявлений…</div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-3 py-4 text-center">
          <div className="text-xs font-medium text-ink">Активных записей нет</div>
          <p className="text-xs text-muted mt-1">Опубликуйте объявление или заранее предупредите пользователей о плановых работах.</p>
        </div>
      ) : (
        <div className="divide-y divide-line rounded-xl border border-line overflow-hidden">
          {items.map((item) => (
            <article key={item.id} className={`p-3 space-y-2 ${item.active ? '' : 'opacity-60'}`}>
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-md ${SEVERITY_CLASS[item.severity]}`}>
                      {SEVERITY_LABEL[item.severity]}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded bg-soft text-muted border border-line">
                      {item.kind === 'maintenance' ? <CalendarClock className="w-3 h-3" /> : <Megaphone className="w-3 h-3" />}
                      {KIND_LABEL[item.kind]}
                    </span>
                    {!item.active && <span className="text-xs px-1.5 py-0.5 rounded bg-soft text-muted">Скрыто</span>}
                  </div>
                  <div className="text-sm font-medium text-ink">{item.title}</div>
                  <p className="text-xs text-muted whitespace-pre-wrap break-words">{item.body}</p>
                  {item.kind === 'maintenance' && (
                    <div className="text-xs text-muted font-mono tabular-nums">
                      {formatDate(item.starts_at)} — {formatDate(item.ends_at)}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    title={item.active ? 'Скрыть со статус-страницы' : 'Показать на статус-странице'}
                    aria-label={item.active ? `Скрыть «${item.title}»` : `Показать «${item.title}»`}
                    disabled={busyId === item.id}
                    onClick={() => void handleToggle(item)}
                    className={`min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-2 rounded-lg border btn-press disabled:opacity-40 ${item.active ? 'bg-ok-soft text-ok border-line' : 'bg-soft text-muted border-line hover:text-ink'}`}
                  >
                    <Power className={`w-3.5 h-3.5 ${busyId === item.id ? 'animate-pulse' : ''}`} />
                  </button>
                  <button
                    type="button"
                    title="Редактировать"
                    aria-label={`Редактировать «${item.title}»`}
                    disabled={busyId === item.id}
                    onClick={() => openEdit(item)}
                    className="min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-ink btn-press disabled:opacity-40"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Удалить"
                    aria-label={`Удалить «${item.title}»`}
                    disabled={busyId === item.id}
                    onClick={() => void handleDelete(item)}
                    className="min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-2 rounded-lg bg-soft hover:bg-bad-soft border border-line text-muted hover:text-bad btn-press disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
};
