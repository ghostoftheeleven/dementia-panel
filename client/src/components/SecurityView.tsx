import React, { useState, useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { SslStatus, Fail2banStatus, PanelSettings } from '../types';
import { api } from '../api';
import { PanelSettingsCard } from './PanelSettingsCard';
import { MigrationCard } from './MigrationCard';
import { TelegramCard } from './TelegramCard';
import { BackupsCard } from './BackupsCard';
import { GuestAccessCard } from './GuestAccessCard';
import { HttpsCard } from './security/HttpsCard';
import { Fail2banCard } from './security/Fail2banCard';
import { CloudflarePanelCard } from './security/CloudflarePanelCard';
import { PanelIpCard } from './security/PanelIpCard';

export const SecurityView: React.FC<{
  publicUrl: string | null;
  onSettingsSaved?: (settings: PanelSettings) => void;
  onMigrationChange?: () => void;
}> = ({ publicUrl, onSettingsSaved, onMigrationChange }) => {
  const [sslStatus, setSslStatus] = useState<SslStatus | null>(null);
  const [f2bStatus, setF2bStatus] = useState<Fail2banStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSecurityData = async () => {
    try {
      const [ssl, f2b] = await Promise.all([api.getSslStatus(), api.getFail2banStatus()]);
      setSslStatus(ssl);
      setF2bStatus(f2b);
      setLoadError(null);
    } catch (err: any) {
      console.error('Ошибка загрузки статуса безопасности:', err);
      setLoadError(err.message || 'Не удалось загрузить настройки безопасности');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void Promise.resolve().then(loadSecurityData);
  }, []);

  if (loading) {
    return <div className="text-center py-24 text-faint text-sm">Загрузка настроек безопасности...</div>;
  }

  // Без данных статуса карточки HTTPS/Fail2ban не показываем: нулевые заглушки выглядели бы как «всё выключено»
  const statusesLoaded = sslStatus !== null || f2bStatus !== null;

  return (
    <div className="space-y-8">
      <PanelSettingsCard onSaved={onSettingsSaved} />
      <GuestAccessCard />
      <TelegramCard />
      <BackupsCard />
      {loadError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 p-4 rounded-2xl bg-bad-soft border border-line text-xs text-bad">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1 min-w-0 break-words">{loadError}</span>
          <button
            onClick={() => void loadSecurityData()}
            className="px-3 py-1.5 rounded-lg bg-soft text-ink text-xs font-medium hover:bg-soft-2 transition"
          >
            Повторить
          </button>
        </div>
      )}
      {statusesLoaded && (
        <HttpsCard sslStatus={sslStatus} onStatusChange={setSslStatus} onReload={loadSecurityData} />
      )}
      <PanelIpCard />
      <CloudflarePanelCard onChanged={() => {
        void loadSecurityData();
        void api.getSettings().then((settings) => onSettingsSaved?.(settings)).catch(() => {
          // После включения HTTPS старый HTTP-адрес вкладки может перестать отвечать: ссылка на новый домен уже показана.
        });
        onMigrationChange?.();
      }} />
      {statusesLoaded && (
        <Fail2banCard f2bStatus={f2bStatus} onReload={loadSecurityData} />
      )}

      {/* Перенос панели на другой сервер */}
      <MigrationCard publicUrl={publicUrl} onStateChange={onMigrationChange} />
    </div>
  );
};
