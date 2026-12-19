export interface AdminUser {
  id: number;
  username: string;
  /** guest — гостевой доступ только для просмотра; нет поля у старых ответов — администратор */
  role?: 'admin' | 'operator' | 'guest';
}

export interface GuestAccess {
  enabled: boolean;
  username: string;
  has_password: boolean;
}

export interface Subscriber {
  id: number;
  name: string;
  token: string;
  enabled: number;
  /** Лимит трафика в байтах (0 — без лимита) */
  traffic_limit: number;
  expire_at: string | null;
  created_at: string;
  /** Приостановлена из-за истечения срока или превышения лимита */
  suspended: boolean;
  expired: boolean;
  /** Отправлено пользователем (upload) */
  total_rx: number;
  /** Получено пользователем (download) */
  total_tx: number;
  traffic_used: number;
  peer_count: number;
  server_ids: number[];
  servers: {
    id: number;
    name: string;
    host: string;
    client_ip: string;
    enabled: number;
  }[];
  /** Страна пользователя (код ISO в нижнем регистре): по ней подписка выбирает мост; null — не задана */
  country: string | null;
  group_name?: string | null;
  tags?: string[];
  notes?: string;
  archived?: boolean;
  tariff_id?: number | null;
}

export interface SubscriberTariff {
  id: number;
  name: string;
  days: number | null;
  traffic_limit: number;
  description: string;
  sort_order: number;
  created_at: string;
}

export interface SubscriberLimitHistoryEntry {
  id: number;
  subscriber_id: number;
  actor: string;
  action: string;
  old_traffic_limit: number | null;
  new_traffic_limit: number | null;
  old_expire_at: string | null;
  new_expire_at: string | null;
  note: string | null;
  created_at: string;
}

export interface SubscriberWriteInput {
  name?: string;
  enabled?: number;
  server_ids?: number[];
  traffic_limit?: number;
  expire_at?: string | null;
  country?: string | null;
  group_name?: string | null;
  tags?: string[];
  notes?: string;
  tariff_id?: number | null;
  archived?: boolean;
}

export interface SubscriberTariffInput {
  name: string;
  days?: number | null;
  traffic_limit?: number;
  description?: string;
  sort_order?: number;
}

export type ServerStatus = 'uninstalled' | 'installing' | 'online' | 'offline' | 'error';
export type ServerMonitorStatus = 'pending' | 'online' | 'offline' | 'error';
export type ServerIndicator = 'ok' | 'warn' | 'bad' | 'idle' | 'installing';

export type NodeProtocol = 'awg' | 'vless';

export type MetricsRange = '1h' | '6h' | '24h' | '7d' | '30d' | '1y';
export type MetricsGranularity = 'raw' | '5m' | '1h' | '6h';

export interface ServerMetricsPoint {
  cpu_percent: number | null;
  load_1m: number | null;
  cpu_cores: number | null;
  ram_total: number | null;
  ram_used: number | null;
  ram_free: number | null;
  ram_percent: number | null;
  disk_total: number | null;
  disk_used: number | null;
  disk_free: number | null;
  disk_percent: number | null;
  swap_total?: number | null;
  swap_used?: number | null;
  swap_free?: number | null;
  swap_percent?: number | null;
  uptime_seconds?: number | null;
  cpu_max?: number | null;
  ram_max?: number | null;
  disk_max?: number | null;
  recorded_at: string;
}

export interface ResourceForecastItem {
  status: 'growing' | 'stable' | 'insufficient_data';
  current_percent: number | null;
  slope_per_day: number | null;
  days_to_90: number | null;
  days_to_100: number | null;
  confidence: 'low' | 'medium' | 'high' | null;
  sample_days: number;
}

export interface ServerResourceForecast {
  disk: ResourceForecastItem;
  ram: ResourceForecastItem;
  cpu: ResourceForecastItem;
}

export interface MetricsSummary {
  cpu_avg: number | null;
  cpu_max: number | null;
  ram_avg: number | null;
  ram_max: number | null;
  disk_avg: number | null;
  disk_max: number | null;
}

export interface ServerMetricsHistory {
  range: MetricsRange;
  granularity?: MetricsGranularity;
  latest: ServerMetricsPoint | null;
  points: ServerMetricsPoint[];
  summary?: MetricsSummary;
  forecast?: ServerResourceForecast;
}

export interface ServerMetricsComparisonItem {
  server_id: number;
  server_name: string;
  country: string | null;
  latest: ServerMetricsPoint | null;
  summary: MetricsSummary;
  forecast: ServerResourceForecast;
  points: ServerMetricsPoint[];
}

export interface ServerMetricsComparison {
  range: MetricsRange;
  granularity: MetricsGranularity;
  servers: ServerMetricsComparisonItem[];
}

export type PluginCategory = 'vpn' | 'service' | 'network' | 'utility';
export type PluginKind = 'builtin' | 'docker-service' | 'runtime';
export type PluginPermission =
  | 'db'
  | 'ssh'
  | 'telegram'
  | 'settings'
  | 'scheduler'
  | 'lifecycle'
  | 'tls'
  | 'secrets'
  | 'protocols'
  | 'backups'
  | 'subscriptions';

export interface PluginChangelogEntry {
  version: string;
  date: string;
  changes: string[];
}

export interface CatalogPluginMenuItem {
  id: string;
  label: string;
  icon?: string;
  guestAllowed?: boolean;
}

export interface DockerInputSpec {
  key: string;
  label: string;
  type: 'text' | 'number' | 'password' | 'boolean';
  default?: string;
  placeholder?: string;
  required?: boolean;
  min?: number;
  max?: number;
}

export interface CatalogPluginItem {
  id: string;
  name: string;
  short_description: string;
  description: string;
  author: string;
  category: PluginCategory;
  version: string;
  kind: PluginKind;
  provides?: string[];
  /** Версия Plugin SDK runtime-плагина (по умолчанию на сервере — 1) */
  sdk_version?: number;
  /** Разрешения, явно запрошенные runtime-плагином Plugin SDK v5 */
  permissions?: PluginPermission[];
  min_panel_version?: string;
  docker?: {
    image: string;
    ports?: { host: number; container: number; protocol?: 'tcp' | 'udp' }[];
    network_mode?: 'bridge' | 'host';
    inputs?: DockerInputSpec[];
    memory_limit?: string;
    cpus?: string;
    cap_drop?: string[];
  };
  changelog: PluginChangelogEntry[];
  repo_id: string;
  repo_name: string;
  repo_builtin: boolean;
  installed: boolean;
  enabled: boolean;
  installed_version: string | null;
  installed_sdk_version?: number;
  installed_permissions?: PluginPermission[];
  update_available: boolean;
  has_client_bundle?: boolean;
  menu?: CatalogPluginMenuItem[];
}

export interface PluginRepoInfo {
  id: string;
  name: string;
  url: string | null;
  description: string | null;
  builtin: boolean;
  plugin_count: number;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface PluginsOverview {
  catalog: CatalogPluginItem[];
  repos: PluginRepoInfo[];
  installed_ids: string[];
}

export type PluginWidgetTone = 'ok' | 'warn' | 'bad' | 'info';

export interface PluginDashboardWidget {
  plugin_id: string;
  id: string;
  title: string;
  value: string;
  detail: string;
  tone: PluginWidgetTone;
}

export interface PluginWidgetsResponse {
  widgets: PluginDashboardWidget[];
}

export interface ServerPluginInstanceInfo {
  plugin_id: string;
  name: string;
  short_description: string;
  version: string;
  container_name: string;
  status: 'not_installed' | 'running' | 'stopped' | 'missing' | 'error';
  last_error: string | null;
  outputs: { label: string; value: string }[];
}

export interface Server {
  country?: string | null;
  id: number;
  name: string;
  host: string;
  ssh_port?: number;
  ssh_user?: string;
  has_ssh_password: boolean;
  has_ssh_key: boolean;
  host_key?: string | null;
  /** Протокол ноды: AmneziaWG или VLESS + Reality (Xray). Для VLESS awg_port — TCP-порт Xray */
  protocol: NodeProtocol;
  awg_port: number;
  deployed_port: number | null;
  subnet: string;
  server_public_key: string | null;
  /** 1 — устаревший формат AmneziaWG 1.x, 3 — актуальный 3.x */
  awg_version: number;
  latest_awg_version: number;
  jc: number;
  jmin: number;
  jmax: number;
  s1: number;
  s2: number;
  s3: number | null;
  s4: number | null;
  /** Число или диапазон «a-b» */
  h1: string;
  h2: string;
  h3: string;
  h4: string;
  i1: string | null;
  i2: string | null;
  i3: string | null;
  i4: string | null;
  i5: string | null;
  header_protection_key: string | null;
  extra_params: Record<string, string>;
  /** Запасные UDP-порты ноды AmneziaWG: заданные и те, что сейчас пересылаются на ноде (только они выдаются в подписке) */
  extra_ports?: number[];
  extra_ports_active?: number[];
  extra_ports_error?: string | null;
  /** Только для protocol = 'vless' */
  reality_sni?: string;
  reality_dest?: string;
  reality_short_ids?: string[];
  xray_flow?: 'xtls-rprx-vision' | '';
  xray_fingerprint?: string;
  xray_transport?: 'tcp' | 'xhttp';
  xhttp_path?: string;
  xhttp_mode?: 'auto' | 'packet-up' | 'stream-up' | 'stream-one';
  /** Вход через CDN Cloudflare (VLESS + XHTTP + TLS); приватный ключ сертификата сервер не отдаёт */
  cdn_enabled?: boolean;
  cdn_cert_ready?: boolean;
  cdn_domain?: string | null;
  cdn_port?: number | null;
  cdn_address?: string | null;
  cdn_expires_at?: string | null;
  cdn_error?: string | null;
  /** Контейнер на ноде: панели (dementia) или найденный контейнер приложения Amnezia */
  container_name: string;
  managed_by: 'demension' | 'amnezia' | 'partner';
  /** Нода партнёрской панели (управляется владельцем, без SSH) */
  remote_panel_id: number | null;
  remote_panel_name: string | null;
  remote_panel_status: string | null;
  status: ServerStatus;
  /** Базовая связность хоста по SSH/метрикам, независимо от того, установлен ли на нём VPN-плагин */
  monitor_status?: ServerMonitorStatus;
  monitor_fail_count?: number;
  monitor_error?: string | null;
  /** Вычисленный сервером цветовой индикатор: ok/warn/bad/idle/installing */
  indicator?: ServerIndicator;
  needs_sync: boolean;
  needs_apply: boolean;
  installing: boolean;
  last_error: string | null;
  /** Последний снимок ресурсов сервера (ЦП, ОЗУ, диск); для партнёрских нод — null */
  metrics?: ServerMetricsPoint | null;
  client_count?: number;
  active_client_count?: number;
  last_seen?: string;
  created_at: string;
  /** Версии ПО AmneziaWG на ноде (собираются фоновым опросом; у нод партнёра — null) */
  node_awg_go: string | null;
  node_awg_tools: string | null;
  node_image: string | null;
  node_image_created: string | null;
  node_info_at: string | null;
  node_update?: NodeImageState | null;
  /** Доступность из выбранных стран (пусто, пока проверка выключена) */
  probes?: ProbeResult[];
  /** Порт заглушки проверки доступности на ноде (null — не установлена) */
  stub_port: number | null;
  /** Бейджи сервисов внешних runtime-плагинов на этой ноде */
  plugin_badges?: string[];
  /** Пользовательские теги сервера для группировки и фильтрации */
  tags?: string[];
}

export interface NodeImageState {
  server_id: number;
  name?: string;
  available: number;
  current_image: string | null;
  latest_image: string | null;
  checked_at: string | null;
  attempted_at: string | null;
  updated_at: string | null;
  result: string | null;
  error: string | null;
}

export interface NodeUpdateSettings { auto_update: boolean; hour_utc: number }
export interface NodeUpdatesOverview {
  settings: NodeUpdateSettings;
  running: boolean;
  active_server: number | null;
  nodes: NodeImageState[];
}

/** Версия панели и последний релиз на GitHub (GET /api/version) */
export interface VersionInfo {
  current: string;
  latest: string | null;
  latest_url: string | null;
  published_at: string | null;
  update_available: boolean;
  releases_url: string;
  checked_at: string | null;
  check_enabled: boolean;
  error: string | null;
}

/** Обновление панели из интерфейса: GET/POST /api/version/update */
export interface PanelUpdateStatus {
  available: boolean;
  reason: string | null;
  current: string;
  state: 'idle' | 'running' | 'success' | 'failed' | 'rolled_back';
  from: string | null;
  to: string | null;
  started_at: string | null;
  finished_at: string | null;
  message: string | null;
  log: string;
}

export interface ServerUpdate extends Pick<Server,
  'reality_sni' | 'reality_dest' | 'reality_short_ids' | 'xray_flow' | 'xray_fingerprint' |
  'xray_transport' | 'xhttp_path' | 'xhttp_mode'
> {
  name?: string;
  host?: string;
  ssh_port?: number;
  ssh_user?: string;
  protocol?: NodeProtocol;
  auth_type?: 'password' | 'key';
  ssh_password?: string;
  ssh_key?: string;
  reset_host_key?: boolean;
  awg_port?: number;
  subnet?: string;
  jc?: number;
  jmin?: number;
  jmax?: number;
  s1?: number;
  s2?: number;
  s3?: number | null;
  s4?: number | null;
  h1?: string;
  h2?: string;
  h3?: string;
  h4?: string;
  i1?: string | null;
  i2?: string | null;
  i3?: string | null;
  i4?: string | null;
  i5?: string | null;
  header_protection_key?: string | null;
}

export interface ScanResult {
  found: boolean;
  message: string;
  containers: { name: string; image: string; running: boolean; managedBy: string }[];
  adopted?: {
    container: string;
    managedBy: string;
    awgVersion: number;
    port: number;
    subnet: string;
    importedPeers: number;
    skippedPeers: number;
  };
  server: Server;
}

export interface Client {
  id: number;
  server_id: number;
  subscriber_id?: number | null;
  name: string;
  client_ip: string;
  client_public_key: string;
  preshared_key: string;
  enabled: number;
  /** Импортирован из существующей установки: приватный ключ неизвестен, конфиг недоступен */
  external: boolean;
  /** Создан панелью партнёра (на своей ноде) */
  partner_id?: number | null;
  partner_name?: string | null;
  /** Заблокирован владельцем ноды */
  owner_blocked: boolean;
  /** Нода партнёра: клиент ещё не создан у владельца */
  pending: boolean;
  /** Нода партнёра: 'blocked' — заблокирован владельцем, 'error: …' — ошибка создания */
  remote_state: string | null;
  /** Отправлено клиентом (upload) */
  total_rx: number;
  /** Получено клиентом (download) */
  total_tx: number;
  last_handshake: string | null;
  created_at: string;
}

export interface QrCodeData {
  qrcode: string;
  config: string;
  clientName: string;
}

export interface SslStatus {
  enabled: boolean;
  hasCert: boolean;
  domain: string | null;
  mode: 'letsencrypt_cf' | 'letsencrypt_http' | 'selfsigned_ip' | 'custom' | null;
  expiresAt: string | null;
  autoRenew: boolean;
  cfTokenSaved?: boolean;
  email?: string | null;
}

export interface CloudflarePanelStatus {
  enabled: boolean;
  domain: string;
  origin_ip: string;
  port: number;
  url: string | null;
  token_saved: boolean;
  email: string;
  listener_ready: boolean;
  error: string | null;
  https_ports: number[];
}

export interface Fail2banStatus {
  installed: boolean;
  active: boolean;
  jail: string;
  totalFailed: number;
  totalBanned: number;
  currentlyBanned: string[];
  maxRetry: number;
  banTime: number;
  findTime: number;
}

export interface CloudflareZone {
  id: string;
  name: string;
}

export interface PanelSettings {
  public_url: string;
  /** База ссылок подписок (резервный домен), пусто — от public_url */
  subscription_url?: string;
  client_dns: string;
  client_mtu: number;
}

export interface SubscriptionSettings {
  title: string;
  description: string;
  update_interval: number;
  remind_days?: number;
  remind_usage?: number;
  announce: string;
  announce_url: string;
  support_url: string;
  support_email: string;
  web_page_url: string;
  sort_order: '' | 'ping' | 'name' | 'none';
  hide_url: boolean;
  clash_auto: boolean;
}

/** «Напрямую, мимо VPN»: страны, домены и сети, трафик к которым идёт не через туннель */
export interface DirectRouting {
  enabled: boolean;
  countries: string[];
  domains: string[];
  cidrs: string[];
  /** Исключать сети из AllowedIPs конфигов AmneziaWG */
  awg: boolean;
  countries_status?: { country: string; networks: number; updated_at: string | null }[];
}

export interface SubscriptionServer {
  id: number;
  name: string;
  host: string;
  status: ServerStatus;
  sub_name: string | null;
  sub_order: number;
}

export interface PartnerUsage {
  clients: number;
  upload: number;
  download: number;
  used: number;
}

export interface Partner {
  id: number;
  name: string;
  token_hint: string;
  enabled: boolean;
  suspended: boolean;
  expired: boolean;
  max_clients: number;
  traffic_limit: number;
  expire_at: string | null;
  last_used_at: string | null;
  last_ip: string | null;
  created_at: string;
  node_ids: number[];
  usage: PartnerUsage;
}

export interface PartnerClient {
  id: number;
  server_id: number;
  server_name: string;
  name: string;
  client_ip: string;
  enabled: boolean;
  owner_blocked: boolean;
  total_rx: number;
  total_tx: number;
  last_handshake: string | null;
  created_at: string;
}

export interface PartnerAuditEntry {
  id: number;
  action: string;
  details: string | null;
  ip: string | null;
  created_at: string;
}

export interface RemotePanel {
  id: number;
  name: string;
  base_url: string;
  partner_name: string | null;
  status: 'pending' | 'online' | 'error' | 'revoked';
  limits: { max_clients: number; traffic_limit: number; expire_at: string | null; suspended: boolean; usage: PartnerUsage } | null;
  last_sync_at: string | null;
  last_error: string | null;
  node_count: number;
  client_count: number;
}

/** Проверка доступности нод из стран (check-host.net) */
export type ProbeStatus = 'ok' | 'partial' | 'fail';

export interface ProbeResult {
  server_id: number;
  country: string;
  /** stub — заглушка с подтверждением по журналу ноды, tcp — подключение к порту (без подтверждения) */
  method: 'stub' | 'tcp' | string;
  ok_nodes: number;
  total_nodes: number;
  /** Сколько узлов дошло до ноды по TCP и по UDP (по журналу заглушки); null — неизвестно */
  tcp_ok: number | null;
  udp_ok: number | null;
  /** Узлы, получившие ответ, хотя до ноды запрос не дошёл (подмена ответа) */
  spoofed: number;
  verified: boolean;
  rtt_ms: number | null;
  checked_at: string;
  status: ProbeStatus;
  /** Globalping: дошло проб / участвовало; gp_eyeball — пробы в сетях провайдеров */
  gp_ok?: number | null;
  gp_total?: number | null;
  gp_eyeball?: boolean | null;
}

export interface ProbeSettings {
  enabled: boolean;
  countries: string[];
  interval_minutes: number;
  show_in_name: boolean;
  show_in_description: boolean;
  /** Второй источник — Globalping (пробы в сетях провайдеров) */
  globalping?: boolean;
}

export interface ProbeCountry {
  code: string;
  name: string;
  nodes: string[];
  cities: string[];
  gp_probes?: number;
  gp_eyeball?: number;
}

export interface ProbesOverview {
  settings: ProbeSettings;
  globalping_budget?: { per_run: number; per_hour: number; limit: number };
  status: { running: boolean; last_run: string | null; error: string | null; next_run: string | null };
  max_countries: number;
  servers: { id: number; name: string; host: string; status: ServerStatus; probe_port: number | null; stub_port: number | null; remote_panel_id: number | null }[];
  results: ProbeResult[];
}

/** Перенос панели на другой сервер (GET /api/migration/status) */
export interface MigrationStatus {
  /** idle — обычная работа; prepared — выдан код; exporting — архив передан, изменения блокируются; migrated — панель заморожена */
  state: 'idle' | 'prepared' | 'exporting' | 'migrated';
  expiresAt: string | null;
  exportedAt: string | null;
  migratedAt: string | null;
  newUrl: string | null;
}

export interface AmneziaImportResult {
  key: string;
  name?: string;
  serverId?: number;
  status: 'adopted' | 'needs_install' | 'ssh_error' | 'exists' | 'invalid';
  message: string;
  importedPeers?: number;
}

/** Мост в стране пользователей (docs/bridges.md) */
export type BridgeStatus = 'uninstalled' | 'installing' | 'online' | 'offline' | 'error';
/** main — мост основной (+ запасной прямой адрес), auto — при недоступности, always — только мост, off — не использовать */
export type BridgeLinkMode = 'main' | 'auto' | 'always' | 'off';

export interface BridgeLink {
  server_id: number;
  server_name: string;
  server_host: string;
  awg_port: number;
  /** Порт на мосту: UDP — на AmneziaWG ноды, TCP — на заглушку ноды */
  listen_port: number;
  mode: BridgeLinkMode;
  /** TCP-порт XHTTP Reality на ноде. null — обычная пересылка DNAT. */
  cascade_port?: number | null;
  cascade_pending?: boolean;
  /** Сквозная проверка пересылки до заглушки ноды; null — ещё не проверялось */
  check_ok: boolean | null;
  checked_at: string | null;
  /** Мост сейчас выдаётся пользователям страны моста (режим auto) */
  active: boolean;
  /** probe — по проверке из страны, clients — по обрыву рукопожатий клиентов */
  reason: 'probe' | 'clients' | null;
  changed_at: string | null;
}

export interface Bridge {
  id: number;
  name: string;
  host: string;
  ssh_port?: number;
  ssh_user?: string;
  host_key?: string | null;
  has_ssh_password: boolean;
  has_ssh_key: boolean;
  country: string;
  status: BridgeStatus;
  installing: boolean;
  needs_apply: boolean;
  last_error: string | null;
  last_seen: string | null;
  created_at: string;
  /** Мост пересылает порт панели (резервный путь к панели и подпискам) */
  panel_forward: number | boolean;
  links: BridgeLink[];
}

/** Публичный IP панели и что от него зависит (GET /api/security/panel-ip) */
export interface PanelIpStatus {
  known: string | null;
  detected: string | null;
  changed: boolean;
  /** Адрес, на который не удалось перевести A-запись домена панели (домен пока ведёт на старый IP) */
  dns_pending: string | null;
  auto: boolean;
  checked_at: string | null;
  uses: { cloudflare_domain: string | null; bridges: number; failover_domain: string | null; public_url_by_ip: boolean; certificate_ip: string | null };
}

export interface PanelIpApplyResult {
  ip: string;
  previous: string | null;
  steps: { ok: boolean; title: string; detail: string }[];
}

/** Диагностика пути «мост → панель» (POST /api/bridges/:id/panel-check) */
export interface PanelPathCheck {
  ok: boolean;
  host: string;
  port: number;
  name: string | null;
  steps: { ok: boolean; title: string; detail: string }[];
}

export interface FailoverDnsCheck {
  domain: string;
  resolved: string[];
  published: string[];
  missing: string[];
  extra: string[];
  error: string | null;
}

/** Резервный домен подписок (docs/bridges.md#failover) */
export interface FailoverStatus {
  enabled: boolean;
  domain: string;
  url: string | null;
  port: number;
  include_panel: boolean;
  origin_ip: string;
  /** Адреса, опубликованные в DNS */
  published: string[];
  /** Адреса, которые должны быть опубликованы сейчас */
  desired: string[];
  error: string | null;
  token_saved: boolean;
  email: string;
  bridges: { id: number; name: string; host: string; status: string; panel_forward: boolean; ipv4: boolean }[];
}

export interface FailoverInput {
  domain: string;
  include_panel?: boolean;
  origin_ip?: string;
  token?: string;
  email?: string;
}

export interface BridgeInput {
  name?: string;
  host?: string;
  ssh_port?: number;
  ssh_user?: string;
  protocol?: NodeProtocol;
  ssh_password?: string;
  ssh_key?: string;
  country?: string;
  panel_forward?: boolean;
  links?: { server_id: number; mode: BridgeLinkMode }[];
}

export interface BridgeOperationResult {
  success: boolean;
  error?: string;
  log?: string;
  bridge: Bridge;
}

export type EventLevel = 'info' | 'warning' | 'error';
export interface PanelEvent {
  id: number;
  level: EventLevel;
  type: string;
  message: string;
  entity_kind: string | null;
  entity_id: string | null;
  created_at: string;
}
export interface EventsPage { items: PanelEvent[]; total: number }
export interface Overview {
  monitors: { up: number; total: number };
  hour: number;
  since: number;
  traffic: { hour: number; rx: number; tx: number }[];
  payments: (Pick<ProviderItem, 'name' | 'amount' | 'currency' | 'next_due' | 'days_left'> & { annual: boolean })[];
  backups: { enabled: boolean; last: string | null; verified: string | null; failed: boolean; verificationFailed: boolean };
  services: { server_id: number | null; plugin_id: string; status: string; updated_at: string | null }[];
}
export interface TelegramSettings {
  enabled: boolean;
  chat_id: string;
  bot_token_saved: boolean;
  notify_info: boolean;
}
export type ProviderTargetType = 'panel' | 'node' | 'bridge';
export type ProviderCurrency = 'RUB' | 'USD' | 'EUR';
export interface ProviderItem {
  target_type: ProviderTargetType;
  target_id: number;
  name: string;
  host: string | null;
  country: string | null;
  url: string | null;
  login: string | null;
  password_saved: boolean;
  amount: number | null;
  currency: ProviderCurrency;
  pay_day: number | null;
  pay_month: number | null;
  /** Ближайший платёж, YYYY-MM-DD (UTC) */
  next_due: string | null;
  days_left: number | null;
  month_usage?: { bytes: number; clients: number };
}
export interface ProviderSettings {
  remind_enabled: boolean;
  remind_days: number[];
  remind_hour: number;
}
export interface ProvidersData {
  items: ProviderItem[];
  settings: ProviderSettings;
  telegram_ready: boolean;
}
export interface ProviderInput {
  url: string;
  login: string;
  /** undefined — не менять, пустая строка — стереть */
  password?: string;
  amount: string;
  currency: ProviderCurrency;
  pay_day: string;
  pay_month: string;
}

export type ProviderBudgets = Record<ProviderCurrency, number | null>;

export interface ProviderCurrencySummary {
  currency: ProviderCurrency;
  monthly_total: number;
  annual_forecast: number;
  budget: number | null;
  budget_percent: number | null;
  over_budget: boolean;
  item_count: number;
}

export interface ProviderCalendarEvent {
  date: string; // YYYY-MM-DD
  days_left: number;
  target_type: ProviderTargetType;
  target_id: number;
  name: string;
  amount: number | null;
  charge_amount: number | null;
  currency: string;
  is_annual: boolean;
}

export interface ProviderMonthlyTrendPoint {
  month: string; // YYYY-MM
  totals: Record<string, number>;
}

export interface ProviderPriceHistoryEntry {
  id: number;
  target_type: ProviderTargetType;
  target_id: number;
  target_name: string;
  amount: number | null;
  currency: string;
  recorded_at: string;
}

export interface ProviderAnalytics {
  budgets: ProviderBudgets;
  currency_summary: ProviderCurrencySummary[];
  calendar: ProviderCalendarEvent[];
  monthly_trend: ProviderMonthlyTrendPoint[];
  price_history: ProviderPriceHistoryEntry[];
}

export interface BackupVerification {
  last_verified_at?: string | null;
  last_verified_file?: string | null;
  restore_check_ms?: number | null;
  last_verify_error?: string | null;
}

export interface BackupCheck {
  at: string;
  file: string | null;
  result: 'list' | 'download' | 'integrity' | 'restore' | 'success';
  duration_ms: number;
}

export type BackupProvider = 'yandex' | 'google' | 'local' | 'webdav' | 's3';

export interface BackupSettings extends BackupVerification {
  revision?: string;
  checks?: Partial<Record<BackupProvider, BackupCheck[]>>;
  mirror_provider?: BackupProvider;
  mirror_status?: BackupVerification;
  mirror_retention?: number;
  mirror_verify?: boolean;
  mirror?: boolean;
  gfs?: boolean;
  enabled: boolean;
  provider: BackupProvider;
  interval_hours: number;
  retention: number;
  yandex_username: string;
  yandex_password_saved: boolean;
  google_client_id: string;
  google_client_secret_saved: boolean;
  google_refresh_token_saved: boolean;
  google_folder_id: string;
  last_run: string | null;
  last_error: string | null;
}
export interface RemoteBackup { id: string; name: string; created_at: string; size: number; legacy?: boolean }

export interface NotificationSettings {
  webhook_enabled: boolean;
  webhook_url_saved: boolean;
  webhook_secret_saved: boolean;
  quiet_hours_enabled: boolean;
  quiet_start_hour: number;
  quiet_end_hour: number;
}

export type ApiKeyScope = 'subscribers:read' | 'subscribers:token' | 'subscribers:write' | 'servers:read' | 'uptime:read';

export interface ApiKeyInfo {
  id: number;
  name: string;
  key_prefix: string;
  scopes: ApiKeyScope[];
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface CdnInput {
  domain: string;
  port: number;
  address?: string;
  origin_ip?: string;
  token?: string;
  email?: string;
}

export type UptimeMonitorType = 'http' | 'tcp' | 'dns';
export type UptimeStatus = 'pending' | 'up' | 'down';

export interface UptimeCheckPoint {
  status: 'up' | 'down';
  latency_ms: number | null;
  checked_at: string;
}

export interface UptimeMonitor {
  id: number;
  name: string;
  /** Группа компонентов на публичной статус-странице; null — общий список */
  component_group?: string | null;
  type: UptimeMonitorType;
  target: string;
  port: number | null;
  interval_sec: number;
  timeout_ms: number;
  expected_status: number;
  keyword: string | null;
  check_ssl: number;
  server_id: number | null;
  notify_telegram: number;
  enabled: number;
  status: UptimeStatus;
  last_checked_at: string | null;
  last_latency_ms: number | null;
  last_error: string | null;
  ssl_expires_at: string | null;
  ssl_days_remaining: number | null;
  fail_count: number;
  uptime_24h: number | null;
  uptime_7d: number | null;
  uptime_30d: number | null;
  avg_latency_24h: number | null;
  /** Начало и конец запланированного обслуживания (ISO UTC); во время него проверки идут, уведомления Telegram отключены */
  maintenance_start: string | null;
  maintenance_end: string | null;
  recent_checks: UptimeCheckPoint[];
}

export interface UptimeIncident {
  id: number;
  monitor_id: number;
  name: string;
  opened_at: string;
  closed_at: string | null;
  /** 1 — сбой попал в окно обслуживания */
  maintenance: number;
  /** Причина закрытия: recovered/deleted/changed; null у открытого инцидента */
  reason: string | null;
}

export interface UptimeIncidentsPage {
  items: UptimeIncident[];
  total: number;
}

/** Безопасная запись хронологии инцидента: без цели монитора, текстов ошибок и внутренних данных */
export interface UptimeIncidentTimelineEntry {
  at: string;
  kind: string;
  state: string;
}

export interface UptimeSettings {
  status_page_enabled: boolean;
  status_page_title: string;
}

export interface UptimeMonitorInput {
  name: string;
  /** Группа компонентов на публичной статус-странице; null/пусто — общий список */
  component_group?: string | null;
  type: UptimeMonitorType;
  target: string;
  port?: number | null;
  interval_sec?: number;
  timeout_ms?: number;
  expected_status?: number;
  keyword?: string | null;
  check_ssl?: boolean;
  server_id?: number | null;
  notify_telegram?: boolean;
  enabled?: boolean;
}


/** Объявление или плановые работы на публичной статус-странице */
export interface StatusAnnouncement {
  id: number;
  kind: 'announcement' | 'maintenance';
  severity: 'info' | 'warn' | 'bad';
  title: string;
  body: string;
  starts_at: string | null;
  ends_at: string | null;
  active: number;
  created_at: string;
}

export interface StatusAnnouncementInput {
  kind: 'announcement' | 'maintenance';
  severity: 'info' | 'warn' | 'bad';
  title: string;
  body: string;
  starts_at?: string | null;
  ends_at?: string | null;
  active?: boolean;
}
