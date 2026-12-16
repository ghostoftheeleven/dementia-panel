import React, { useEffect, useState } from 'react';
import { Database, Download, Loader2, Sparkles } from 'lucide-react';
import { api } from '../../api';
import { formatBytes } from '../../utils';
import { useFeedback } from '../ui/feedback-context';

const SECRET_KEY_RE = /token|auth|secret|password|key|session|cookie|jwt/i;

export const DatabaseMaintenanceCard: React.FC = () => {
  const { toast } = useFeedback();
  const [stats, setStats] = useState<{
    db_size_bytes: number | null;
    wal_size_bytes: number | null;
    page_count: number;
    freelist_count: number;
    schema_version: number;
  } | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getDbStats()
      .then((data) => {
        if (!cancelled) setStats(data);
      })
      .catch(() => {
        // Не блокируем экран безопасности при ошибке чтения статистики БД
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleMaintenance = async () => {
    setRunning(true);
    try {
      const res = await api.runDbMaintenance();
      setStats(res.stats);
      toast('База данных оптимизирована', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось оптимизировать БД', 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleExportUiPrefs = () => {
    const exported: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || SECRET_KEY_RE.test(k)) continue;
      const v = localStorage.getItem(k);
      if (v !== null) exported[k] = v;
    }
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), preferences: exported }, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'dementia-ui-preferences.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Настройки интерфейса экспортированы (без токенов)', 'success');
  };

  return (
    <section className="bg-card border border-line rounded-2xl p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-paper border border-line text-muted">
            <Database className="w-4 h-4" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-ink">База данных и настройки интерфейса</h2>
            <p className="text-xs text-muted mt-0.5">Контроль размера SQLite, безопасная оптимизация и экспорт локальных настроек UI.</p>
          </div>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl bg-paper border border-line p-3">
            <div className="text-muted">Размер БД</div>
            <div className="font-mono text-sm text-ink mt-1">
              {stats.db_size_bytes !== null ? formatBytes(stats.db_size_bytes) : '—'}
            </div>
          </div>
          <div className="rounded-xl bg-paper border border-line p-3">
            <div className="text-muted">Журнал WAL</div>
            <div className="font-mono text-sm text-ink mt-1">
              {stats.wal_size_bytes !== null ? formatBytes(stats.wal_size_bytes) : '0 Б'}
            </div>
          </div>
          <div className="rounded-xl bg-paper border border-line p-3">
            <div className="text-muted">Схема SQLite</div>
            <div className="font-mono text-sm text-ink mt-1">v{stats.schema_version}</div>
          </div>
          <div className="rounded-xl bg-paper border border-line p-3">
            <div className="text-muted">Свободных страниц</div>
            <div className="font-mono text-sm text-ink mt-1">{stats.freelist_count} / {stats.page_count}</div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void handleMaintenance()}
          disabled={running}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-brand text-on-accent text-xs font-semibold btn-press disabled:opacity-50"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          Оптимизировать БД
        </button>
        <button
          type="button"
          onClick={handleExportUiPrefs}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-paper border border-line text-xs text-ink hover:bg-soft btn-press"
        >
          <Download className="w-3.5 h-3.5 text-muted" />
          Экспорт настроек интерфейса
        </button>
      </div>
    </section>
  );
};
