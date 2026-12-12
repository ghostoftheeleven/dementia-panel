import React, { useEffect, useState } from 'react';
import { Lock, Cloud, Globe, FileText, Server, Power } from 'lucide-react';
import type { CloudflarePanelStatus, SslStatus } from '../../types';
import { HTTPS_SWITCH_NOTE, switchToHttps } from './https';
import { CloudflareTab } from './CloudflareTab';
import { HttpIssueTab } from './HttpIssueTab';
import { IpCertificateTab } from './IpCertificateTab';
import { CustomCertificateTab } from './CustomCertificateTab';
import { api } from '../../api';
import { SecurityBanner, type BannerMessage } from './SecurityBanner';
import { useFeedback } from '../ui/feedback-context';

export const HttpsCard: React.FC<{
  sslStatus: SslStatus | null;
  cfStatus?: CloudflarePanelStatus | null;
  cfError?: string | null;
  onStatusChange: (status: SslStatus) => void;
  onCfStatusChange?: (status: CloudflarePanelStatus) => void;
  onReload: () => void;
  onDomainChanged?: () => void;
}> = ({ sslStatus, cfStatus, cfError, onStatusChange, onCfStatusChange, onReload, onDomainChanged }) => {
  const { confirm } = useFeedback();
  const [sslTab, setSslTab] = useState<'cf' | 'http' | 'ip' | 'custom'>('cf');
  const [message, setMessage] = useState<BannerMessage | null>(null);
  const [localCfStatus, setLocalCfStatus] = useState<CloudflarePanelStatus | null>(null);
  const [localCfError, setLocalCfError] = useState<string | null>(null);
  const [disablingProxy, setDisablingProxy] = useState(false);

  const isCfControlled = cfStatus !== undefined;
  const activeCfStatus = isCfControlled ? cfStatus : localCfStatus;
  const activeCfError = cfError || localCfError || activeCfStatus?.error || null;

  useEffect(() => {
    if (isCfControlled) return;
    let active = true;
    api.getCloudflarePanel()
      .then((s) => {
        if (!active) return;
        setLocalCfStatus(s);
        setLocalCfError(null);
      })
      .catch((err: unknown) => {
        if (active) setLocalCfError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [isCfControlled]);

  const updateCfStatus = (next: CloudflarePanelStatus) => {
    if (isCfControlled) onCfStatusChange?.(next);
    else setLocalCfStatus(next);
  };

  const handleToggleSsl = async () => {
    if (!sslStatus) return;
    try {
      const targetState = !sslStatus.enabled;
      await api.toggleSsl(targetState);
      onStatusChange({ ...sslStatus, enabled: targetState });
      setMessage({
        type: 'success',
        text: targetState
          ? 'HTTPS активирован.' + HTTPS_SWITCH_NOTE
          : 'HTTPS отключен. Панель работает по обычному HTTP.',
      });
      if (targetState) switchToHttps(sslStatus.domain);
      else if (window.location.protocol === 'https:') {
        setTimeout(() => {
          window.location.href = `http://${window.location.host}${window.location.pathname}`;
        }, 2000);
      }
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleDisableProxy = async () => {
    const ok = await confirm({
      title: 'Отключить проксирование?',
      message: 'DNS-запись останется, но начнёт указывать напрямую на IP сервера. HTTPS и текущий адрес панели сохранятся.',
      confirmLabel: 'Отключить',
    });
    if (!ok) return;
    setDisablingProxy(true);
    setMessage(null);
    try {
      const next = await api.disableCloudflarePanel();
      updateCfStatus(next);
      if (onDomainChanged) onDomainChanged();
      else onReload();
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setDisablingProxy(false);
    }
  };

  const tokenSaved = Boolean(sslStatus?.cfTokenSaved || activeCfStatus?.token_saved);

  return (
    <>
      <SecurityBanner message={message} onClose={() => setMessage(null)} />

      <section
        aria-label="Домен и HTTPS панели"
        className="bg-card border border-line rounded-2xl p-6 sm:p-8 shadow-pop space-y-6"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-line">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-ok-soft border border-line flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5 text-ok" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-ink tracking-wide">Домен и HTTPS</h2>
              <p className="text-xs text-muted">
                TLS-сертификат, автовыпуск Let&apos;s Encrypt, проксирование домена через Cloudflare или сертификат на IP
              </p>
              {tokenSaved && <p className="text-xs text-ok mt-1">API токен Cloudflare уже сохранён</p>}
            </div>
          </div>

          {/* SSL Status Badge and Toggle */}
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  sslStatus?.enabled ? 'bg-ok' : 'bg-faint'
                }`}
              />
              <span className="text-xs font-semibold text-ink">
                {sslStatus?.enabled ? 'HTTPS АКТИВЕН' : 'HTTP (НЕ ЗАЩИЩЕНО)'}
              </span>
            </div>

            <button
              onClick={handleToggleSsl}
              disabled={!sslStatus?.hasCert}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition btn-press ${
                sslStatus?.enabled
                  ? 'bg-soft text-ink hover:bg-soft-2 border border-line'
                  : 'bg-brand hover:bg-brand text-on-accent disabled:opacity-40'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              <span>{sslStatus?.enabled ? 'Выключить HTTPS' : 'Включить HTTPS'}</span>
            </button>
          </div>
        </div>

        {/* Current Certificate & Cloudflare Proxy Details */}
        {(sslStatus?.hasCert || activeCfStatus?.enabled || activeCfError) && (
          <div className="p-4 bg-paper border border-line rounded-2xl space-y-3 text-xs">
            {sslStatus?.hasCert && (
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <span className="text-faint font-medium">Активный сертификат:</span>
                  <div className="flex items-center gap-2 font-mono text-ink">
                    <Globe className="w-3.5 h-3.5 text-ok" />
                    <span>{sslStatus.domain || 'Сертификат установлен'}</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="text-faint font-medium">Режим выпуска:</span>
                  <div className="text-ink font-semibold uppercase">
                    {sslStatus.mode === 'letsencrypt_cf'
                      ? 'Let’s Encrypt (Cloudflare DNS)'
                      : sslStatus.mode === 'letsencrypt_http'
                        ? 'Let’s Encrypt (HTTP-01)'
                        : sslStatus.mode === 'selfsigned_ip'
                          ? 'IP SAN Certificate'
                          : 'Пользовательский PEM'}
                  </div>
                </div>

                {sslStatus.expiresAt && (
                  <div className="space-y-1">
                    <span className="text-faint font-medium">Действителен до:</span>
                    <div className="text-ok font-mono">
                      {new Date(sslStatus.expiresAt).toLocaleDateString()}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeCfStatus?.enabled && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-line first:pt-0 first:border-t-0">
                <div className="flex flex-wrap items-center gap-2 text-ok">
                  <Cloud className="w-4 h-4 text-warn shrink-0" />
                  <span>Проксирование Cloudflare включено:</span>
                  {activeCfStatus.url && (
                    <a
                      className="underline font-mono break-all text-ink hover:text-ok"
                      href={activeCfStatus.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {activeCfStatus.url}
                    </a>
                  )}
                  <span className="text-faint font-mono">(TCP {activeCfStatus.port})</span>
                </div>

                <button
                  type="button"
                  disabled={disablingProxy}
                  onClick={handleDisableProxy}
                  className="bg-soft hover:bg-soft-2 text-ink border border-line text-xs px-3 py-1.5 rounded-lg transition disabled:opacity-50"
                >
                  {disablingProxy ? 'Отключение…' : 'Отключить проксирование'}
                </button>
              </div>
            )}

            {activeCfError && (
              <p role="alert" className="text-xs text-bad pt-2 border-t border-line first:pt-0 first:border-t-0">
                {activeCfError}
              </p>
            )}
          </div>
        )}

        {/* SSL / Domain Method Tabs */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-line pb-2 overflow-x-auto">
            <button
              type="button"
              onClick={() => setSslTab('cf')}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition whitespace-nowrap ${
                sslTab === 'cf' ? 'bg-soft text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              <Cloud className="w-4 h-4 text-warn" />
              <span>Cloudflare (Рекомендуется)</span>
            </button>

            <button
              type="button"
              onClick={() => setSslTab('ip')}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition whitespace-nowrap ${
                sslTab === 'ip' ? 'bg-soft text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              <Server className="w-4 h-4 text-info" />
              <span>Сертификат на IP-адрес</span>
            </button>

            <button
              type="button"
              onClick={() => setSslTab('http')}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition whitespace-nowrap ${
                sslTab === 'http' ? 'bg-soft text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              <Globe className="w-4 h-4 text-ok" />
              <span>Let&apos;s Encrypt (HTTP-01)</span>
            </button>

            <button
              type="button"
              onClick={() => setSslTab('custom')}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition whitespace-nowrap ${
                sslTab === 'custom' ? 'bg-soft text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              <FileText className="w-4 h-4 text-accent" />
              <span>Свой сертификат (PEM)</span>
            </button>
          </div>

          {sslTab === 'cf' && (
            <CloudflareTab
              key={activeCfStatus ? `${activeCfStatus.enabled}-${activeCfStatus.domain}-${activeCfStatus.port}` : 'cf-init'}
              sslStatus={sslStatus}
              cfStatus={activeCfStatus}
              onCfStatusChange={updateCfStatus}
              setMessage={setMessage}
              onReload={onReload}
              onDomainChanged={onDomainChanged}
            />
          )}
          {sslTab === 'ip' && <IpCertificateTab sslStatus={sslStatus} setMessage={setMessage} onReload={onReload} />}
          {sslTab === 'http' && <HttpIssueTab sslStatus={sslStatus} setMessage={setMessage} onReload={onReload} />}
          {sslTab === 'custom' && <CustomCertificateTab sslStatus={sslStatus} setMessage={setMessage} onReload={onReload} />}
        </div>
      </section>
    </>
  );
};
