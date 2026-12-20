import type { Express, Request, Response } from 'express';
import {
  UptimeService,
  type PublicDailyHistoryItem,
  type PublicMonitorStatus,
  type PublicStatus,
  type PublicStatusGroup,
} from './uptime.service.js';

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!);
}

function stripInvalidXmlChars(value: string): string {
  let result = '';
  for (const char of value) {
    const cp = char.codePointAt(0)!;
    if (
      cp === 0x09 || cp === 0x0a || cp === 0x0d
      || (cp >= 0x20 && cp <= 0xd7ff)
      || (cp >= 0xe000 && cp <= 0xfffd)
      || (cp >= 0x10000 && cp <= 0x10ffff)
    ) {
      result += char;
    }
  }
  return result;
}

function escapeXml(value: unknown): string {
  return escapeHtml(stripInvalidXmlChars(String(value)));
}

function parseDateValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDateTime(value: string | null | undefined): string {
  const parsed = parseDateValue(value);
  if (parsed === null) return '—';
  const date = new Date(parsed);
  return `${pad2(date.getUTCDate())}.${pad2(date.getUTCMonth() + 1)}.${date.getUTCFullYear()} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())} UTC`;
}

function formatRssDate(value: string | null | undefined, fallback: string): string {
  const parsed = parseDateValue(value) ?? parseDateValue(fallback) ?? Date.now();
  return new Date(parsed).toUTCString();
}

function formatPercent(value: number | null): string {
  if (value === null) return '—';
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

function formatLatency(value: number | null): string {
  return value === null ? '—' : `${Math.round(value)} мс`;
}

const monitorStatusText: Record<PublicMonitorStatus['status'], string> = {
  up: 'Работает',
  down: 'Недоступен',
  pending: 'Ожидает проверки',
};

const groupStatusText: Record<PublicStatusGroup['status'], string> = {
  operational: 'Работает',
  degraded: 'Есть перебои',
  maintenance: 'Обслуживание',
  pending: 'Ожидание проверок',
};

const severityText = {
  info: 'Информация',
  warn: 'Важно',
  bad: 'Сбой',
} as const;

function renderDailyHistory(days: PublicDailyHistoryItem[]): string {
  return days.map((day) => {
    const className = day.checks === 0
      ? 'empty'
      : day.down_checks === 0
        ? 'good'
        : (day.uptime_percent ?? 0) >= 95
          ? 'warn'
          : 'bad';
    const title = day.checks === 0
      ? `${day.date}: проверок не было`
      : `${day.date}: доступность ${formatPercent(day.uptime_percent)}, проверок ${day.checks}, сбоев ${day.down_checks}`;
    return `<span class="${className}" title="${escapeHtml(title)}"></span>`;
  }).join('');
}

function renderMonitor(monitor: PublicMonitorStatus): string {
  return `<article class="component">
  <div class="component-head">
    <div>
      <h3>${escapeHtml(monitor.name)}</h3>
      <div class="component-meta"><span>${escapeHtml(monitor.type.toUpperCase())}</span>${monitor.in_maintenance ? '<span class="mini-badge maintenance">Обслуживание</span>' : ''}</div>
    </div>
    <span class="status-pill ${escapeHtml(monitor.status)}">${escapeHtml(monitorStatusText[monitor.status])}</span>
  </div>
  <div class="history" role="img" aria-label="Доступность по дням за последние 30 дней">${renderDailyHistory(monitor.daily_history)}</div>
  <div class="history-labels"><span>30 дней назад</span><span>Сегодня</span></div>
  <dl class="metrics">
    <div><dt>24 часа</dt><dd>${escapeHtml(formatPercent(monitor.uptime_24h))}</dd></div>
    <div><dt>30 дней</dt><dd>${escapeHtml(formatPercent(monitor.uptime_30d))}</dd></div>
    <div><dt>Задержка</dt><dd>${escapeHtml(formatLatency(monitor.last_latency_ms))}</dd></div>
  </dl>
</article>`;
}

function renderGroup(group: PublicStatusGroup, monitors: Map<number, PublicMonitorStatus>): string {
  const components = group.monitor_ids
    .map((id) => monitors.get(id))
    .filter((monitor): monitor is PublicMonitorStatus => Boolean(monitor))
    .map(renderMonitor)
    .join('');
  return `<section class="group">
  <div class="group-head">
    <h2>${escapeHtml(group.name)}</h2>
    <span class="group-status ${escapeHtml(group.status)}">${escapeHtml(groupStatusText[group.status])}</span>
  </div>
  <div class="components">${components}</div>
</section>`;
}

function renderNotices(status: PublicStatus): string {
  const announcements = status.announcements.map((item) => `<article class="notice ${escapeHtml(item.severity)}">
  <div class="notice-kind">${escapeHtml(severityText[item.severity])}</div>
  <div>
    <h2>${escapeHtml(item.title)}</h2>
    ${item.body ? `<p>${escapeHtml(item.body)}</p>` : ''}
  </div>
</article>`).join('');

  const maintenances = status.maintenances.map((item) => {
    const start = item.starts_at ? formatDateTime(item.starts_at) : null;
    const end = item.ends_at ? formatDateTime(item.ends_at) : null;
    const window = start && end ? `${start} — ${end}` : start ?? (end ? `до ${end}` : 'время уточняется');
    return `<article class="notice maintenance">
  <div class="notice-kind">${item.status === 'scheduled' ? 'Запланировано' : 'Идёт сейчас'}</div>
  <div>
    <h2>${escapeHtml(item.title)}</h2>
    <p class="notice-time">${escapeHtml(window)}</p>
    ${item.body ? `<p>${escapeHtml(item.body)}</p>` : ''}
  </div>
</article>`;
  }).join('');

  if (!announcements && !maintenances) return '';
  return `<section class="notices" aria-label="Объявления и плановые работы">${announcements}${maintenances}</section>`;
}

/** Самодостаточная HTML-страница публичного статуса: без внешних шрифтов, скриптов и CDN. */
export function renderPublicStatusHtml(status: PublicStatus): string {
  const monitors = new Map(status.monitors.map((monitor) => [monitor.id, monitor]));
  const groups = status.groups.map((group) => renderGroup(group, monitors)).join('');
  const overallText = status.overall_status === 'operational'
    ? 'Всё работает'
    : status.overall_status === 'degraded'
      ? 'Есть перебои'
      : 'Ожидание проверок';

  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(status.title)}</title>
<style>
:root {
  color-scheme: dark;
  --page: #0c1017;
  --card: #141b25;
  --card-soft: #1b2431;
  --line: #2a3647;
  --ink: #f3f6fb;
  --muted: #abb9cb;
  --faint: #9eafc5;
  --ok: #52dfaf;
  --bad: #fb7185;
  --warn: #ffb95e;
  --info: #79b8ff;
  --violet: #ad97ff;
}
* { box-sizing: border-box; }
html { background: var(--page); }
body {
  margin: 0;
  min-height: 100vh;
  background: var(--page);
  color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 15px;
  line-height: 1.55;
}
a { color: var(--ink); text-decoration-color: var(--faint); text-underline-offset: 3px; }
a:hover { text-decoration-color: var(--ink); }
.page { width: min(960px, calc(100% - 32px)); margin: 0 auto; padding: 48px 0 32px; }
.header { display: flex; justify-content: space-between; gap: 24px; align-items: flex-start; margin-bottom: 24px; }
.eyebrow { margin: 0 0 6px; color: var(--faint); font-size: 12px; letter-spacing: .12em; text-transform: uppercase; }
h1, h2, h3, p { margin-top: 0; }
h1 { margin-bottom: 0; font-size: clamp(28px, 5vw, 42px); line-height: 1.1; letter-spacing: -.03em; }
.updated { color: var(--muted); font-size: 13px; white-space: nowrap; padding-top: 10px; }
.overall { border: 1px solid var(--line); border-radius: 14px; background: var(--card); padding: 20px; display: flex; align-items: center; gap: 14px; margin-bottom: 24px; }
.overall strong { font-size: 18px; }
.dot { width: 12px; height: 12px; border-radius: 50%; flex: none; background: var(--faint); box-shadow: 0 0 0 5px color-mix(in srgb, currentColor 10%, transparent); }
.overall.operational .dot, .status-pill.up, .group-status.operational { color: var(--ok); }
.overall.operational .dot { background: var(--ok); }
.overall.degraded .dot, .status-pill.down, .group-status.degraded { color: var(--bad); }
.overall.degraded .dot { background: var(--bad); }
.overall.pending .dot, .status-pill.pending, .group-status.pending { color: var(--warn); }
.overall.pending .dot { background: var(--warn); }
.notices { display: grid; gap: 12px; margin-bottom: 28px; }
.notice { display: grid; grid-template-columns: 112px 1fr; gap: 16px; border: 1px solid var(--line); border-radius: 14px; background: var(--card); padding: 16px; }
.notice h2 { font-size: 16px; margin-bottom: 4px; }
.notice p { color: var(--muted); margin-bottom: 0; white-space: pre-wrap; }
.notice-kind { color: var(--info); font-size: 12px; font-weight: 650; letter-spacing: .05em; text-transform: uppercase; }
.notice.warn .notice-kind { color: var(--warn); }
.notice.bad .notice-kind { color: var(--bad); }
.notice.maintenance .notice-kind, .mini-badge.maintenance, .group-status.maintenance { color: var(--violet); }
.notice-time { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
.group { margin-top: 28px; }
.group-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; border-bottom: 1px solid var(--line); padding-bottom: 10px; margin-bottom: 12px; }
.group-head h2 { margin: 0; font-size: 17px; letter-spacing: -.01em; }
.group-status, .status-pill, .mini-badge { font-size: 12px; font-weight: 650; }
.components { display: grid; gap: 10px; }
.component { border: 1px solid var(--line); border-radius: 14px; background: var(--card); padding: 16px; }
.component-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 14px; }
.component h3 { margin: 0 0 4px; font-size: 15px; }
.component-meta { color: var(--faint); display: flex; gap: 8px; align-items: center; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.status-pill { border: 1px solid currentColor; border-radius: 999px; padding: 3px 9px; white-space: nowrap; background: var(--card-soft); }
.history { display: grid; grid-template-columns: repeat(30, 1fr); gap: 3px; height: 30px; }
.history span { display: block; min-width: 0; border-radius: 3px; background: var(--line); }
.history span.good { background: var(--ok); opacity: .78; }
.history span.warn { background: var(--warn); opacity: .82; }
.history span.bad { background: var(--bad); opacity: .86; }
.history span.empty { background: #2a3647; opacity: .55; }
.history-labels { display: flex; justify-content: space-between; color: var(--faint); font-size: 11px; margin-top: 5px; }
.metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 14px 0 0; }
.metrics div { border-top: 1px solid var(--line); padding-top: 9px; }
.metrics dt { color: var(--faint); font-size: 12px; }
.metrics dd { margin: 2px 0 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; font-variant-numeric: tabular-nums; }
.empty { color: var(--muted); border: 1px solid var(--line); border-radius: 14px; padding: 24px; text-align: center; }
.footer { margin-top: 36px; padding-top: 18px; border-top: 1px solid var(--line); color: var(--muted); display: flex; justify-content: space-between; gap: 16px; font-size: 13px; }
.footer-links { display: flex; gap: 16px; }
@media (max-width: 640px) {
  .page { width: min(100% - 20px, 960px); padding-top: 28px; }
  .header, .footer { flex-direction: column; }
  .updated { padding-top: 0; }
  .notice { grid-template-columns: 1fr; gap: 6px; }
  .metrics { grid-template-columns: 1fr; }
  .component-head { align-items: flex-start; }
}
</style>
</head>
<body>
<main class="page">
  <header class="header">
    <div>
      <p class="eyebrow">Публичный статус</p>
      <h1>${escapeHtml(status.title)}</h1>
    </div>
    <div class="updated">Обновлено: ${escapeHtml(formatDateTime(status.updated_at))}</div>
  </header>

  <section class="overall ${escapeHtml(status.overall_status)}" aria-live="polite">
    <span class="dot" aria-hidden="true"></span>
    <strong>${escapeHtml(overallText)}</strong>
  </section>

  ${renderNotices(status)}

  ${groups || '<div class="empty">Публичные компоненты пока не настроены.</div>'}
</main>
<footer class="page footer">
  <span>Данные обновляются автоматически. Внутренние адреса и тексты ошибок не публикуются.</span>
  <nav class="footer-links" aria-label="Машиночитаемые форматы">
    <a href="/api/uptime/public">JSON</a>
    <a href="/api/uptime/public.rss">RSS</a>
  </nav>
</footer>
</body>
</html>`;
}

interface RssItem {
  title: string;
  description: string;
  guid: string;
  date: string;
}

function renderRssItem(item: RssItem, link: string, fallbackDate: string): string {
  return `  <item>
    <title>${escapeXml(item.title)}</title>
    <link>${escapeXml(link)}</link>
    <guid isPermaLink="false">${escapeXml(item.guid)}</guid>
    <pubDate>${escapeXml(formatRssDate(item.date, fallbackDate))}</pubDate>
    <description>${escapeXml(item.description)}</description>
  </item>`;
}

/** RSS 2.0 только с публичными названиями компонентов и статусами — без URL, IP и текстов ошибок. */
export function renderPublicStatusRss(status: PublicStatus, baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  const link = `${base}/status`;
  const items: RssItem[] = [
    ...status.announcements.map((item) => ({
      title: `Объявление: ${item.title}`,
      description: item.body || item.title,
      guid: `announcement-${item.id}`,
      date: item.created_at,
    })),
    ...status.maintenances.map((item) => {
      const window = [
        item.starts_at ? `Начало: ${formatDateTime(item.starts_at)}` : '',
        item.ends_at ? `Окончание: ${formatDateTime(item.ends_at)}` : '',
      ].filter(Boolean).join('; ');
      return {
        title: `${item.status === 'scheduled' ? 'Плановые работы' : 'Технические работы'}: ${item.title}`,
        description: [item.body, window].filter(Boolean).join('\n') || item.title,
        guid: `maintenance-${item.id}`,
        date: item.starts_at ?? status.updated_at,
      };
    }),
    ...status.monitors.filter((monitor) => monitor.status === 'down').map((monitor) => ({
      title: `Недоступен компонент: ${monitor.name}`,
      description: `Текущий статус компонента «${monitor.name}»: недоступен.`,
      guid: `monitor-${monitor.id}-${monitor.last_checked_at ?? status.updated_at}`,
      date: monitor.last_checked_at ?? status.updated_at,
    })),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>${escapeXml(status.title)}</title>
  <link>${escapeXml(link)}</link>
  <description>Публичный статус сервисов</description>
  <language>ru</language>
  <lastBuildDate>${escapeXml(formatRssDate(status.updated_at, status.updated_at))}</lastBuildDate>
  <ttl>5</ttl>
${items.map((item) => renderRssItem(item, link, status.updated_at)).join('\n')}
</channel>
</rss>
`;
}

function requestBaseUrl(req: Request): string {
  return `${req.protocol}://${req.get('host') ?? 'localhost'}`;
}

export function publicStatusHtmlHandler(_req: Request, res: Response): void {
  const status = UptimeService.getPublicStatus();
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!status) {
    res.status(404).send('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Статус отключен</title><body>Публичная статус-страница отключена</body></html>');
    return;
  }
  res.send(renderPublicStatusHtml(status));
}

export function publicStatusRssHandler(req: Request, res: Response): void {
  const status = UptimeService.getPublicStatus();
  res.setHeader('Cache-Control', 'no-cache');
  if (!status) {
    res.status(404).type('text/plain; charset=utf-8').send('Публичная статус-страница отключена');
    return;
  }
  res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
  res.send(renderPublicStatusRss(status, requestBaseUrl(req)));
}

/** Регистрирует только публичные страницы; вызывать до раздачи SPA, чтобы /status не перехватывался fallback. */
export function registerPublicStatusRoutes(app: Express): void {
  app.get('/api/uptime/public.rss', publicStatusRssHandler);
  app.get('/status', publicStatusHtmlHandler);
}
