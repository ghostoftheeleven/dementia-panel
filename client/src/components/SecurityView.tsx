import { NavigationCard } from './security/NavigationCard';
import type { NavigationPrefs } from '../uiPreferences';
import React, { useState, useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CloudflarePanelStatus, Fail2banStatus, PanelSettings, SslStatus } from '../types';
import { api } from '../api';
import { PanelSettingsCard } from './PanelSettingsCard';
import { MigrationCard } from './MigrationCard';
import { TelegramCard } from './TelegramCard';
import { BackupsCard } from './BackupsCard';
import { GuestAccessCard } from './GuestAccessCard';
import { OperatorAccessCard } from './OperatorAccessCard';
import { NotificationsCard } from './NotificationsCard';
import { ApiKeysCard } from './ApiKeysCard';
import { HttpsCard } from './security/HttpsCard';
import { Fail2banCard } from './security/Fail2banCard';
import { PanelIpCard } from './security/PanelIpCard';
import { DatabaseMaintenanceCard } from './security/DatabaseMaintenanceCard';

export const SecurityView: React.FC<{
  owner?: string;
  navigation?: NavigationPrefs;
  onNavigationChange?: (next: NavigationPrefs) => void;
  publicUrl: string | null;
  onSettingsSaved?: (settings: PanelSettings) => void;
  onMigrationChange?: () => void;
}> = ({ owner = 'local', navigation, onNavigationChange, publicUrl, onSettingsSaved, onMigrationChange }) => {
  const [sslStatus, setSslStatus] = useState<SslStatus | null>(null);
  const [cfStatus, setCfStatus] = useState<CloudflarePanelStatus | null>(null);
  const [cfError, setCfError] = useState<string | null>(null);
  const [f2bStatus, setF2bStatus] = useState<Fail2banStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSecurityData = async () => {
    try {
      const [ssl, f2b, cfResult] = await Promise.all([
        api.getSslStatus(),
        api.getFail2banStatus(),
        api.getCloudflarePanel()
          .then((status) => ({ status, error: null as string | null }))
          .catch((err: unknown) => ({ status: null as CloudflarePanelStatus | null, error: err instanceof Error ? err.message : String(err) })),
      ]);
      setSslStatus(ssl);
      setF2bStatus(f2b);
      setCfStatus(cfResult.status);
      setCfError(cfResult.error);
      setLoadError(null);
    } catch (err: unknown) {
      console.error('Ошибка загрузки статуса безопасности:', err);
      setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить настройки безопасности');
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
      {navigation && onNavigationChange && <NavigationCard value={navigation} change={onNavigationChange} />}
      <PanelSettingsCard onSaved={onSettingsSaved} />
      <GuestAccessCard />
      <OperatorAccessCard />
      <TelegramCard />
      <NotificationsCard />
      <ApiKeysCard />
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
        <HttpsCard
          sslStatus={sslStatus}
          cfStatus={cfStatus}
          cfError={cfError}
          onStatusChange={setSslStatus}
          onCfStatusChange={setCfStatus}
          onReload={loadSecurityData}
          onDomainChanged={() => {
            void loadSecurityData();
            void api.getSettings().then((settings) => onSettingsSaved?.(settings)).catch(() => {
              // После включения HTTPS старый HTTP-адрес вкладки может перестать отвечать: ссылка на новый домен уже показана.
            });
            onMigrationChange?.();
          }}
        />
      )}
      <PanelIpCard />
      {statusesLoaded && (
        <Fail2banCard f2bStatus={f2bStatus} onReload={loadSecurityData} />
      )}

      <DatabaseMaintenanceCard owner={owner} />

      {/* Перенос панели на другой сервер */}
      <MigrationCard publicUrl={publicUrl} onStateChange={onMigrationChange} />
    </div>
  );
};
