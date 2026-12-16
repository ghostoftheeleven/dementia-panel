/**
 * Единый формат плагинов Dementia Panel и встроенный «Официальный каталог Dementia».
 * Тот же JSON-формат используется для сторонних репозиториев (catalog.json).
 */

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
  | 'subscriptions'
  | 'storage:read'
  | 'storage:write'
  | 'tasks:register'
  | 'health:register'
  | 'services:register';

export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  'db',
  'ssh',
  'telegram',
  'settings',
  'scheduler',
  'lifecycle',
  'tls',
  'secrets',
  'protocols',
  'backups',
  'subscriptions',
  'storage:read',
  'storage:write',
  'tasks:register',
  'health:register',
  'services:register',
];

export interface PluginChangelogEntry {
  version: string;
  date: string;
  changes: string[];
}

export interface DockerPortSpec {
  host: number;
  container: number;
  protocol?: 'tcp' | 'udp';
}

export interface DockerOutputSpec {
  label: string;
  /** Шаблон со значениями {{host}}, {{port}}, {{env.KEY}} */
  value: string;
}

export interface DockerInputSpec {
  /** Имя переменной для шаблона {{input.KEY}} и/или совпадающего ключа env */
  key: string;
  label: string;
  type: 'text' | 'number' | 'password' | 'boolean';
  default?: string;
  placeholder?: string;
  required?: boolean;
  min?: number;
  max?: number;
}

export interface DockerServiceSpec {
  image: string;
  ports?: DockerPortSpec[];
  env?: Record<string, string>;
  volumes?: string[];
  network_mode?: 'bridge' | 'host';
  /** Аргументы командной строки контейнера (каждый элемент экранируется отдельно) */
  command?: string[];
  /** HTTPS-ссылка на скрипт приложения (загружается на ноду в /opt/dementia-plugins/<id>/app.py и монтируется :ro в /app/app.py) */
  script_url?: string;
  /** SHA-256 хэш скрипта в hex: без него script_url не скачивается (используется встроенная копия панели, либо установка запрещена) */
  script_sha256?: string;
  /** Запуск контейнера в режиме --read-only с --tmpfs /tmp */
  read_only?: boolean;
  /** Поля формы перед установкой; значения подставляются в env как {{input.KEY}} и/или переопределяют одноимённый ключ env */
  inputs?: DockerInputSpec[];
  /** Ограничение памяти контейнера (`--memory`), формат 128m/1g/512k */
  memory_limit?: string;
  /** Ограничение CPU контейнера (`--cpus`), 0.1–32 */
  cpus?: string;
  /** Linux capabilities, отбрасываемые у контейнера (`--cap-drop`) */
  cap_drop?: string[];
  output?: DockerOutputSpec[];
}

export interface PluginRuntimeSpec {
  /** HTTPS-ссылка на серверный ESM-модуль (server.mjs) */
  server_url?: string;
  /** SHA-256 хэш server.mjs в hex (обязателен при server_url) */
  server_sha256?: string;
  /** HTTPS-ссылка на клиентский ESM-модуль (client.mjs) */
  client_url?: string;
  /** SHA-256 хэш client.mjs в hex (обязателен при client_url) */
  client_sha256?: string;
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'password';
  default?: string | number | boolean;
  options?: string[];
  required?: boolean;
  description?: string;
}

export interface PluginDeclaredService {
  id: string;
  name: string;
  kind: string;
  description?: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  short_description: string;
  description: string;
  author: string;
  category: PluginCategory;
  version: string;
  kind: PluginKind;
  /** Какие разделы/возможности панели открывает встроенный плагин */
  provides?: string[];
  /** Только для kind === 'docker-service' */
  docker?: DockerServiceSpec;
  /** Загружаемые ESM-бандлы плагина (только для официального репозитория) */
  runtime?: PluginRuntimeSpec;
  /** Минимально требуемая версия Plugin SDK (по умолчанию 1) */
  sdk_version?: number;
  permissions?: PluginPermission[];
  /** Идентификаторы включённых плагинов, необходимые для установки и работы */
  dependencies?: string[];
  /** Декларативная схема настроек плагина (Plugin SDK v6) */
  settings_schema?: PluginSettingField[];
  /** Сервисы, которые плагин может показывать в общем инвентаре (Plugin SDK v6) */
  services?: PluginDeclaredService[];
  /** Минимально требуемая версия Dementia Panel (X.Y.Z) */
  min_panel_version?: string;
  changelog: PluginChangelogEntry[];
}

export interface PluginCatalogDocument {
  schema_version: 1;
  name: string;
  description: string;
  plugins: PluginManifest[];
}

export const OFFICIAL_REPO_ID = 'official';

/** Постоянная ссылка на официальный публичный репозиторий плагинов Dementia Panel */
export const OFFICIAL_CATALOG_URL =
  'https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/main/catalog.json';

/** Резервный стартовый снимок каталога на случай первого запуска без доступа к GitHub */
export const OFFICIAL_CATALOG: PluginCatalogDocument = {
  "schema_version": 1,
  "name": "Официальный каталог Dementia",
  "description": "Официальный репозиторий плагинов Dementia Panel (обновляется независимо от релизов панели).",
  "plugins": [
    {
      "id": "amneziawg",
      "name": "AmneziaWG",
      "short_description": "VPN-ноды AmneziaWG 1.x / 3.x, подписки, мосты и импорт из AmneziaVPN.",
      "description": "Полная поддержка протокола AmneziaWG: развёртывание контейнеров amneziawg-go по SSH, параметры обфускации 3.x (Jc/Jmin/Jmax, S1–S4, H1–H4, I1–I5, защита заголовков), горячая синхронизация пиров, запасные UDP-порты, импорт существующих нод и ключей vpn://, автообновляемые подписки (Incy, Hiddify / sing-box, mihomo), мосты-ретрансляторы и партнёрский доступ.",
      "author": "Dementia Team",
      "category": "vpn",
      "version": "2.4.0",
      "kind": "runtime",
      "provides": [
        "vpn",
        "subscribers",
        "subscription",
        "bridges",
        "partners"
      ],
      "changelog": [
        {
          "version": "2.4.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений и дашборд-виджетом статуса нод AmneziaWG."
          ]
        },
        {
          "version": "2.3.0",
          "date": "2026-12-12",
          "changes": [
            "Исправлен разбор `awg show dump` в диагностике: первая 29-колоночная строка интерфейса больше не засчитывается как лишний пир и не искажает статус рукопожатий и счётчики трафика.",
            "Актуализирован справочник клиентов (2026-12-12): добавлены Clash Mi (включая iOS/macOS), Throne (ex-NekoRay), Sparkle, Koala Clash, Clash Nyanpasu, FlClashX, Karing (с оговоркой про macOS AWG 3.1), WireSock Secure Connect и полный список ручных клиентов; названия клиентов в интерфейсе стали кликабельными ссылками.",
            "Исправлен массовый переход AWG 1.x → 3.x (прямой вызов /upgrade-protocol), устранено зависание удалённых нод и расширено отслеживание изменений параметров обфускации.",
            "В deploy-скрипт добавлена Docker-метка io.dementia-panel.managed=amneziawg для надёжной проверки владения контейнером."
          ]
        },
        {
          "version": "2.2.0",
          "date": "2026-12-11",
          "changes": [
            "Добавлена диагностика ноды (GET /nodes/:id/diagnostics): активные пиры с handshake < 3 мин, текущий и рекомендованный MTU.",
            "Добавлен мастер массового перехода онлайн-нод AWG 1.x на 3.x с прогрессом и предупреждением."
          ]
        },
        {
          "version": "2.1.3",
          "date": "2026-12-11",
          "changes": [
            "Исправлено выравнивание иконок в кнопках и карточках (замена классов Tailwind, отсутствующих в CSS-сборке панели, на inline-flex/flex и штатные утилиты)."
          ]
        },
        {
          "version": "2.1.2",
          "date": "2026-12-09",
          "changes": [
            "Добавлена защита от дрейфа схемы БД ядра: роуты /summary и /nodes проверяют наличие ожидаемых колонок таблиц servers, subscribers и bridges через PRAGMA table_info и при несовместимости схемы возвращают graceful degradation (schema_compatible: false) вместо необработанного SQL-исключения."
          ]
        },
        {
          "version": "2.1.1",
          "date": "2026-12-04",
          "changes": [
            "Исправлено отображение бейджа «AmneziaWG» на новых серверах (status = uninstalled), на которых AmneziaWG ещё не устанавливался; уточнена проверка блокировки удаления плагина."
          ]
        },
        {
          "version": "2.1.0",
          "date": "2026-12-04",
          "changes": [
            "Все действия управления AmneziaWG-нодой (установка, переустановка, синхронизация, параметры обфускации, применение, сканирование, переход на 3.x и запасные UDP-порты) перенесены в рабочую область плагина «Ноды AmneziaWG»."
          ]
        },
        {
          "version": "2.0.0",
          "date": "2026-12-03",
          "changes": [
            "Полностью вынесен из ядра панели в самостоятельный внешний runtime-плагин (kind: runtime).",
            "Скрипт развёртывания deploy-awg.sh теперь поставляется в server.mjs и отдаётся панели через ctx.registerProtocolProvider('awg') — обновления установки AmneziaWG не требуют релизов панели.",
            "Бейджи «AmneziaWG» на нодах и блокировка удаления плагина при наличии развёрнутых AWG-нод перенесены в плагин (SDK v2).",
            "Добавлен клиентский бандл client.mjs: экран «Ноды AmneziaWG» с версией AWG, параметрами обфускации и справочником клиентов, а также компактный слот параметров обфускации на странице ноды."
          ]
        },
        {
          "version": "1.4.1",
          "date": "2026-12-02",
          "changes": [
            "Hiddify / sing-box: добавлен persistent_keepalive_interval: 25 для удержания UDP-сессии за NAT/CGNAT без частых отвалов.",
            "Hiddify / sing-box: отключён mtu_discovery (убирает лишние ICMP-пробы при старте и сбросы TCP), интервал urltest увеличен до 3m (idle_timeout: 30m), для чисто-AWG профилей передаётся ipv6-mode: ipv4_only.",
            "Теги нод в профиле Hiddify очищаются от шумных статусов пробинга (флаги/галочки)."
          ]
        },
        {
          "version": "1.4.0",
          "date": "2026-12-02",
          "changes": [
            "Генератор подписок Hiddify / sing-box JSON (endpoints type: awg, hex header_protection_key, preshared_key, параметры AWG 3.x) вынесен внутрь плагина через ctx.registerSubscriptionFormatter.",
            "Дальнейшие правки форматов подписок выходят только через обновление плагина AmneziaWG без релизов панели."
          ]
        },
        {
          "version": "1.3.0",
          "date": "2026-12-02",
          "changes": [
            "Подключён внешний загружаемый runtime-модуль (server.mjs) с проверкой SHA-256 на /api/p/amneziawg.",
            "Справочник клиентов и сводка AmneziaWG теперь обновляются напрямую из репозитория dementia-plugins без релизов панели."
          ]
        },
        {
          "version": "1.2.2",
          "date": "2026-12-02",
          "changes": [
            "Схема AmneziaWG для Hiddify сверена с исходным кодом hiddify-sing-box (option/awg.go): параметры обфускации во вложенном объекте awg, h1–h4 строками, preshared_key в peers, доп. параметры AWG 3.x."
          ]
        },
        {
          "version": "1.2.0",
          "date": "2026-12-02",
          "changes": [
            "Добавлен формат подписок sing-box JSON для Hiddify (?format=singbox / ?format=hiddify и автоопределение по User-Agent) с поддержкой AmneziaWG и VLESS Reality."
          ]
        },
        {
          "version": "1.1.0",
          "date": "2026-12-02",
          "changes": [
            "Актуализирован справочник клиентов с поддержкой подписок AmneziaWG.",
            "Добавлено аварийное удаление моста из панели без SSH и при зависшем каскаде XHTTP."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-01",
          "changes": [
            "Выделен в официальный плагин из базовой поставки панели."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/amneziawg/server.mjs",
        "server_sha256": "60ec4f6a8bebc89a86230e657b19753736e0f8138e63209f45bd97ca4bb195da",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/amneziawg/client.mjs",
        "client_sha256": "29122cf9f393c900076e6b45680f2aa1d43401322c5ed90fc040d80445b014de"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "lifecycle",
        "protocols",
        "subscriptions"
      ]
    },
    {
      "id": "vless-reality",
      "name": "VLESS Reality",
      "short_description": "VPN-ноды Xray VLESS + Reality (TCP / XHTTP) и вход через Cloudflare CDN.",
      "description": "Развёртывание контейнеров Xray (VLESS + Reality) по SSH: подбор сайтов маскировки SNI, генерация ключей и shortId, транспорт TCP и XHTTP, опциональный вход через Cloudflare CDN, выдача в общих подписках и клиентах.",
      "author": "Dementia Team",
      "category": "vpn",
      "version": "2.3.1",
      "kind": "runtime",
      "provides": [
        "vpn",
        "subscribers",
        "subscription",
        "bridges",
        "partners"
      ],
      "changelog": [
        {
          "version": "2.3.1",
          "date": "2026-12-13",
          "changes": [
            "Добавлена поддержка ARM64-нод (aarch64/arm64) для установки Xray."
          ]
        },
        {
          "version": "2.3.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений и дашборд-виджетом статуса нод VLESS и здоровья Reality SNI."
          ]
        },
        {
          "version": "2.2.3",
          "date": "2026-12-13",
          "changes": [
            "Восстановление прежнего контейнера, конфига и правил фаервола при ошибке повторного развёртывания; интервал проверки возвращает Promise"
          ]
        },
        {
          "version": "2.2.2",
          "date": "2026-12-13",
          "changes": [
            "Образ Xray закреплён по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тега в реестре."
          ]
        },
        {
          "version": "2.2.1",
          "date": "2026-12-12",
          "changes": [
            "Усилена проверка владения контейнером dementia-xray: добавлена метка io.dementia-panel.managed=vless-reality и проверка монтирования /etc/xray в дополнение к marker-файлу."
          ]
        },
        {
          "version": "2.2.0",
          "date": "2026-12-11",
          "changes": [
            "Добавлена фоновая (раз в 6 часов) и ручная проверка здоровья Reality SNI всех активных нод с уведомлениями в журнал событий и Telegram (с дедупликацией).",
            "На карточках VLESS-нод отображается индикатор здоровья SNI и пинг."
          ]
        },
        {
          "version": "2.1.4",
          "date": "2026-12-11",
          "changes": [
            "Исправлено выравнивание иконок в кнопках и карточках (замена классов Tailwind, отсутствующих в CSS-сборке панели, на inline-flex/flex и штатные утилиты)."
          ]
        },
        {
          "version": "2.1.3",
          "date": "2026-12-09",
          "changes": [
            "Deploy-скрипт теперь записывает в firewall-state только те правила ufw/firewalld, которые реально добавила панель; при teardown ноды плагин удаляет эти правила по сохранённому состоянию и не трогает чужие.",
            "Удалены мёртвые дубликаты генерации server config и клиентских VLESS/mihomo/sing-box конфигураций: ядро использует встроенный XrayService, а от провайдера требуются только deploy-скрипт и операции подбора Reality SNI."
          ]
        },
        {
          "version": "2.1.2",
          "date": "2026-12-09",
          "changes": [
            "Docker-образ Xray закреплён на конкретном релизном теге ghcr.io/xtls/xray-core:26.11.9 вместо плавающего latest — исключены непредсказуемые обновления и несовместимости конфигурации при переустановке."
          ]
        },
        {
          "version": "2.1.1",
          "date": "2026-12-04",
          "changes": [
            "Исправлено отображение бейджа «VLESS Reality» на неустановленных серверах (status = uninstalled) и проверка блокировки удаления плагина."
          ]
        },
        {
          "version": "2.1.0",
          "date": "2026-12-04",
          "changes": [
            "Все действия управления VLESS-нодой (установка, переустановка, синхронизация, параметры Reality, применение параметров и проверка SNI) перенесены в рабочую область плагина «Ноды VLESS»."
          ]
        },
        {
          "version": "2.0.0",
          "date": "2026-12-03",
          "changes": [
            "Полностью вынесен из ядра панели в самостоятельный внешний runtime-плагин (kind: runtime).",
            "Скрипт установки Xray, подбор и проверка Reality SNI, генерация конфигов/URI, бейджи и блокировка удаления при наличии VLESS-нод теперь поставляются в server.mjs через Plugin SDK v3.",
            "Добавлен клиентский бандл client.mjs: экран «Ноды VLESS Reality» со справочником клиентов и диагностикой SNI, а также компактный слот на странице ноды."
          ]
        },
        {
          "version": "1.1.0",
          "date": "2026-12-02",
          "changes": [
            "Подключён внешний загружаемый runtime-модуль (server.mjs) с проверкой SHA-256 на /api/p/vless-reality."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-01",
          "changes": [
            "Выделен в официальный плагин из базовой поставки панели.",
            "Поддержка Reality TCP/XHTTP, подбора SNI и входа через Cloudflare CDN."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/c89c4464be91e74f0c37da4f922168d24e4d5bdd/plugins/vless-reality/server.mjs",
        "server_sha256": "5d41a83f441a358a3e589731c2ccbcd434de0c6e6b7c94b84766d6a39c5add90",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/c89c4464be91e74f0c37da4f922168d24e4d5bdd/plugins/vless-reality/client.mjs",
        "client_sha256": "e86f01d32c2ebecb3cd92d4ab8cd41070ac6fca09c7866414b6b010ec6905ad4"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "telegram",
        "scheduler",
        "lifecycle",
        "protocols"
      ]
    },
    {
      "id": "rustdesk",
      "name": "RustDesk Server",
      "short_description": "Собственный сервер удалённого рабочего стола (hbbs + hbbr) на любой ноде.",
      "description": "Развёртывает официальный RustDesk Server (ID-сервер hbbs и Relay-сервер hbbr) на выбранной ноде по SSH с автозапуском, проверкой состояния и выдачей ID/Relay-адресов и публичного ключа. Приватный ключ остаётся только на ноде.",
      "author": "Dementia Team",
      "category": "service",
      "version": "2.2.0",
      "kind": "runtime",
      "changelog": [
        {
          "version": "2.2.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений и дашборд-виджетом развёрнутых серверов RustDesk."
          ]
        },
        {
          "version": "2.1.1",
          "date": "2026-12-13",
          "changes": [
            "Образ rustdesk-server закреплён по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тега в реестре."
          ]
        },
        {
          "version": "2.1.0",
          "date": "2026-12-11",
          "changes": [
            "Добавлены строка быстрой настройки и встроенный SVG QR-код для мобильного и десктопного клиента RustDesk.",
            "Добавлены параметры ENCRYPTED_ONLY, ALWAYS_USE_RELAY и опциональные WebSocket-порты 21118–21119.",
            "Добавлены операции перезапуска, обновления образа, просмотра логов hbbs/hbbr и ротации ключей."
          ]
        },
        {
          "version": "2.0.3",
          "date": "2026-12-11",
          "changes": [
            "Исправлено выравнивание иконок в кнопках и карточках (замена классов Tailwind, отсутствующих в CSS-сборке панели, на inline-flex/flex и штатные утилиты)."
          ]
        },
        {
          "version": "2.0.2",
          "date": "2026-12-09",
          "changes": [
            "Удалён мёртвый параметр stdin рядом с input при вызове executeCommand.",
            "Контейнеры hbbs и hbbr запускаются с --cap-drop ALL: образ rustdesk/rustdesk-server:1.1.16 работает от root в scratch-образе, но слушает только порты выше 1024 и не требует дополнительных capabilities."
          ]
        },
        {
          "version": "2.0.1",
          "date": "2026-12-09",
          "changes": [
            "Docker-образ закреплён на стабильном версионном теге rustdesk/rustdesk-server:1.1.16 вместо latest.",
            "Исправлен откат фаервола при неудачной повторной установке: если старые контейнеры не удалось вернуть в рабочее состояние, открытые в ходе установки порты закрываются, чтобы не оставлять фаервол открытым для мёртвого сервиса."
          ]
        },
        {
          "version": "2.0.0",
          "date": "2026-12-03",
          "changes": [
            "Полностью вынесен из ядра панели в самостоятельный внешний runtime-плагин (kind: runtime).",
            "Скрипт установки hbbs/hbbr, управление портами 21115–21117, teardown при удалении ноды, бейджи ноды, собственная таблица plugin_rustdesk_instances и слот карточки сервера (mountServerSlot) теперь целиком поставляются в server.mjs и client.mjs."
          ]
        },
        {
          "version": "1.1.0",
          "date": "2026-12-02",
          "changes": [
            "Переведён на реальные загружаемые ESM-бандлы (server.mjs + client.mjs) с проверкой SHA-256.",
            "Обновляется напрямую из репозитория dementia-plugins без перезапуска и обновления панели."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-01",
          "changes": [
            "Выделен в официальный плагин из базовой поставки панели.",
            "Контроль портов 21115–21117, диагностика логов контейнеров и предупреждение при смене адреса ноды."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/rustdesk/server.mjs",
        "server_sha256": "5d319ea3ecc706788ec657b29940374250f1a8f296adaa140c64c55ee7160e93",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/rustdesk/client.mjs",
        "client_sha256": "c6b7c55a882d7b8e8ebc588c71e27acc4f84ac66d3acee3a6cd859d472c73bce"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "lifecycle"
      ]
    },
    {
      "id": "adguard-home",
      "name": "AdGuard Home",
      "short_description": "Сетевой DNS-блокировщик рекламы и трекеров на любой ноде с автонастройкой, статистикой и управлением защитой.",
      "description": "Развёртывает официальный AdGuard Home на выбранной ноде по SSH: автоматически освобождает порт 53 от DNSStubListener (systemd-resolved) с полным откатом при удалении, генерирует и шифрует пароль администратора без открытия незащищённого мастера настройки, настраивает фаервол, показывает живую статистику запросов/блокировок и позволяет включать или приостанавливать DNS-защиту прямо из панели.",
      "author": "Dementia Team",
      "category": "network",
      "version": "1.3.0",
      "kind": "runtime",
      "changelog": [
        {
          "version": "1.3.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений и дашборд-виджетом DNS-нод и срока действия TLS-сертификатов."
          ]
        },
        {
          "version": "1.2.2",
          "date": "2026-12-13",
          "changes": [
            "Образ AdGuard Home закреплён по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тега в реестре."
          ]
        },
        {
          "version": "1.2.1",
          "date": "2026-12-12",
          "changes": [
            "Веб-админка новых установок по умолчанию привязывается к 127.0.0.1 (web_bind_local=1) без открытия HTTP-порта в firewall.",
            "Пароль администратора больше не отдаётся в обычном GET /credentials — добавлен отдельный POST /credentials/reveal с записью в журнал событий."
          ]
        },
        {
          "version": "1.2.0",
          "date": "2026-12-11",
          "changes": [
            "Docker-образ закреплён на стабильном теге adguard/adguardhome:v0.107.70 вместо latest.",
            "Добавлена кнопка «Использовать как DNS для VPN» в 1 клик, операции перезапуска, обновления образа и просмотра логов.",
            "Добавлены управление DNS-перезаписями (DNS Rewrites), пресеты блоклистов и опциональный HTTPS + DoH/DoT через общий ACME DNS-01 SDK панели."
          ]
        },
        {
          "version": "1.1.1",
          "date": "2026-12-11",
          "changes": [
            "Исправлено выравнивание иконок в кнопках и карточках (замена классов Tailwind, отсутствующих в CSS-сборке панели, на inline-flex/flex и штатные утилиты)."
          ]
        },
        {
          "version": "1.1.0",
          "date": "2026-12-09",
          "changes": [
            "Добавлен опциональный режим привязки веб-админки к 127.0.0.1 (web_bind_local): порт публикуется только на loopback и не открывается в фаерволе.",
            "При публичной привязке веб-админки в интерфейсе показывается явное предупреждение о передаче Basic Auth по открытому HTTP с рекомендацией использовать VPN или SSH-туннель."
          ]
        },
        {
          "version": "1.0.2",
          "date": "2026-12-08",
          "changes": [
            "Закрыт публичный open resolver: при установке и перезапуске AdGuard Home автоматически настраивает allowed_clients для loopback и частных/VPN-подсетей (127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, ::1, fc00::/7).",
            "В панель добавлены отображение фактического списка доступа, предупреждение об open resolver и редактор дополнительных IP/CIDR клиентов с сохранением disallowed_clients и blocked_hosts."
          ]
        },
        {
          "version": "1.0.1",
          "date": "2026-12-04",
          "changes": [
            "Исправлена ошибка INSTALL_START / STATUS_START: unbound variable в установочном bash-скрипте AdGuard Home.",
            "При повторной установке/перезапуске существующего AdGuard Home пароль администратора автоматически синхронизируется из admin.secret в БД панели."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-04",
          "changes": [
            "Первый релиз официального runtime-плагина AdGuard Home (server.mjs + client.mjs).",
            "Автоматическая первичная настройка без открытого мастера на порту 3000, шифрование пароля администратора в БД панели.",
            "Корректная обработка порта 53 на Ubuntu/Debian (systemd-resolved DNSStubListener) с автоматическим восстановлением при удалении.",
            "Выбор порта веб-интерфейса (по умолчанию 8084), живая статистика DNS-запросов/блокировок, переключение защиты и слот на странице ноды."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/adguard-home/server.mjs",
        "server_sha256": "171b7cad08304a4eef58e3a41b5112c29f6d657bbed76926c46861fbc6cad64d",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/adguard-home/client.mjs",
        "client_sha256": "84c3aed6031c5cee3aabfcefc1d683e62c9c8799d4cbd9e1cf353f56cc0bbb11"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "settings",
        "scheduler",
        "lifecycle",
        "tls",
        "secrets"
      ]
    },
    {
      "id": "stalwart-mail",
      "name": "Stalwart Mail",
      "short_description": "Корпоративный почтовый сервер Stalwart (SMTP/IMAP/JMAP, zstd-сжатие и дедупликация вложений, S3) + опциональная веб-почта SnappyMail.",
      "description": "Развёртывает официальный Stalwart Mail Server на выбранной ноде по SSH (порты 25, 143, 465, 587, 993, 4190 и веб-админка) с опциональной лёгкой веб-почтой SnappyMail.\n\nПоддерживает автоматическое zstd-сжатие и дедупликацию писем/вложений, подключение внешнего S3-хранилища (Cloudflare R2, Backblaze B2, MinIO, Yandex S3), генерацию и проверку DNS-записей (A/MX/SPF/DMARC/PTR), проверку исходящего порта 25 у хостера и безопасное хранение начального пароля администратора в зашифрованном виде.",
      "author": "Dementia Team",
      "category": "service",
      "version": "1.5.0",
      "kind": "runtime",
      "changelog": [
        {
          "version": "1.5.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений и дашборд-виджетом почтовых серверов Stalwart."
          ]
        },
        {
          "version": "1.4.2",
          "date": "2026-12-13",
          "changes": [
            "Веб-почта SnappyMail обновлена с v2.38.2 до v3.3.1: теги v2 удалены из реестра (установка веб-почты уже не работала), а в v2.38.2 остались неисправленные уязвимости SSRF и XSS, закрытые в ветке v3. Том данных и порт интеграции не изменились.",
            "Образы Stalwart и SnappyMail закреплены по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тегов в реестре."
          ]
        },
        {
          "version": "1.4.1",
          "date": "2026-12-12",
          "changes": [
            "Заголовок Authorization: Basic убран из аргументов командной строки curl (передаётся через временный файл -K с правами 0600 и stdin).",
            "Веб-админка и SnappyMail новых установок по умолчанию привязываются к 127.0.0.1 без публикации по открытому HTTP.",
            "Раскрытие пароля администратора переведено на отдельный POST /credentials/reveal с журналированием."
          ]
        },
        {
          "version": "1.4.0",
          "date": "2026-12-11",
          "changes": [
            "Образ веб-почты SnappyMail закреплён на версионном теге djmaze/snappymail:v2.38.2.",
            "Добавлено автоподтягивание DKIM-записи через Stalwart API и проверка DKIM в dns-check.",
            "Расширено управление ящиками и доменами: смена пароля, квота, алиасы, домены, просмотр очереди писем, логов и мастер настройки S3-хранилища."
          ]
        },
        {
          "version": "1.3.2",
          "date": "2026-12-11",
          "changes": [
            "Исправлено выравнивание иконок в кнопках и карточках (замена классов Tailwind, отсутствующих в CSS-сборке панели, на inline-flex/flex и штатные утилиты)."
          ]
        },
        {
          "version": "1.3.1",
          "date": "2026-12-09",
          "changes": [
            "Сохранение логина и пароля админки теперь выполняется только после успешной проверки через management API Stalwart на ноде (JMAP по SSH к 127.0.0.1); при неверных данных возвращается понятная ошибка 400.",
            "В форму установки добавлено предупреждение, что до выпуска сертификата Let’s Encrypt веб-админка Stalwart и SnappyMail доступны по открытому HTTP."
          ]
        },
        {
          "version": "1.3.0",
          "date": "2026-12-05",
          "changes": [
            "Почтовые ящики прямо в панели: в карточке ноды появился раздел «Почтовые ящики» — список ящиков с занятым местом и квотой, создание новых (логин, пароль, необязательная квота) и удаление с подтверждением. Работает через management API Stalwart (JMAP) с сохранёнными учётными данными администратора.",
            "Административные учётные записи защищены от удаления через панель."
          ]
        },
        {
          "version": "1.2.0",
          "date": "2026-12-05",
          "changes": [
            "Исправлена потеря данных: тома /etc/stalwart и /var/lib/stalwart теперь смонтированы на хост (раньше конфигурация мастера и вся почта жили в анонимных томах контейнера и терялись при его пересоздании). При обновлении образа данные существующих установок автоматически переносятся из старого контейнера.",
            "Исправлен вход в веб-админку после мастера настройки (ошибка «Unknown client id»): контейнеру передаются STALWART_HOSTNAME и STALWART_PUBLIC_URL, hostname мастера предзаполнен, вход работает по https://<mail-host>/admin. В карточке ноды теперь раздельно показаны адрес мастера настройки и постоянный адрес админки, плюс индикатор завершения настройки.",
            "Проброшен порт 443 (HTTPS-веб-интерфейс и выпуск сертификата Let’s Encrypt через TLS-ALPN-01); порт добавлен в проверки конфликтов и правила фаервола. Установка на ноду, где 443 уже занят, отклоняется с понятной ошибкой.",
            "В DNS-подсказки добавлены служебные CNAME (autoconfig, autodiscover, mta-sts, ua-auto-config), без которых не пройдёт заказ сертификата.",
            "Образ закреплён на мажорный тег stalwartlabs/stalwart:v1. ВНИМАНИЕ: после обновления плагина нажмите «Обновить образ» на каждой ноде — это пересоздаст контейнер с правильными томами и перенесёт данные."
          ]
        },
        {
          "version": "1.1.0",
          "date": "2026-12-05",
          "changes": [
            "Добавлена быстрая кнопка «Перезапустить» (docker restart за пару секунд без скачивания образа — удобно сразу после завершения мастера настройки Stalwart); обновление образа вынесено в отдельную кнопку «Обновить образ».",
            "Добавлено сохранение нового логина и пароля админки Stalwart прямо из карточки плагина (PUT /servers/:id/credentials, пароль шифруется в БД панели)."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-04",
          "changes": [
            "Первый релиз официального runtime-плагина Stalwart Mail (server.mjs + client.mjs).",
            "Развёртывание stalwartlabs/stalwart с опциональной веб-почтой SnappyMail, сохранением начального пароля администратора в зашифрованном виде и настройкой фаервола.",
            "Диагностика исходящего порта 25 с ноды, генерация готовых DNS-записей (A/MX/SPF/DMARC/PTR) и проверка DNS прямо из панели."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/stalwart-mail/server.mjs",
        "server_sha256": "ca7d6ea7aecdd1e901d87b09f1f989db6bd8e60ff6023c218ea46c1f6fade07e",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/stalwart-mail/client.mjs",
        "client_sha256": "da074b57c24b70dfdafaea3ad3329ac6c3225aecb149a3767781c529da261196"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "lifecycle",
        "secrets"
      ]
    },
    {
      "id": "privatebin",
      "name": "PrivateBin",
      "short_description": "Шифрованный обмен текстом и паролями со сквозным шифрованием в браузере.",
      "description": "Минималистичный self-hosted сервис для безопасной передачи паролей, ключей и конфигураций: шифрование происходит в браузере (сервер не видит текст), поддерживаются одноразовые ссылки «удалить после прочтения». Работает в одном лёгком контейнере (~15 МБ ОЗУ).\n\nВажно: контейнер слушает открытый HTTP без TLS. Шифрование содержимого выполняется на клиенте, но для защиты веб-сессии от MITM рекомендуется HTTPS-прокси или доступ через VPN.",
      "author": "Dementia Team",
      "category": "utility",
      "version": "1.0.3",
      "kind": "docker-service",
      "docker": {
        "image": "privatebin/nginx-fpm-alpine:2.1.1-alpine3.25@sha256:432163f3560adcb2179a2d73a4f94c9665fa17d8e2f73ea98e895bd5a459c83d",
        "ports": [
          {
            "host": 8088,
            "container": 8080,
            "protocol": "tcp"
          }
        ],
        "output": [
          {
            "label": "Веб-адрес",
            "value": "http://{{host}}:{{port}}"
          }
        ],
        "volumes": [
          "privatebin_data:/srv/data"
        ]
      },
      "changelog": [
        {
          "version": "1.0.3",
          "date": "2026-12-13",
          "changes": [
            "Образ закреплён по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тега в реестре."
          ]
        },
        {
          "version": "1.0.2",
          "date": "2026-12-11",
          "changes": [
            "Добавлен именованный том privatebin_data:/srv/data для сохранения заметок при обновлении и пересоздании контейнера."
          ]
        },
        {
          "version": "1.0.1",
          "date": "2026-12-09",
          "changes": [
            "Docker-образ закреплён на проверенной версии privatebin/nginx-fpm-alpine:2.1.1-alpine3.25 вместо плавающего stable.",
            "В описание добавлено явное предупреждение об HTTP без TLS и рекомендация использовать HTTPS-прокси или VPN."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-01",
          "changes": [
            "Первый декларативный Docker-плагин в официальном каталоге.",
            "Запуск в изолированном контейнере на порту 8088/tcp."
          ]
        }
      ]
    },
    {
      "id": "librespeed",
      "name": "LibreSpeed",
      "short_description": "Тест реальной скорости канала, пинга и джиттера до выбранной ноды.",
      "description": "Лёгкий self-hosted Speedtest прямо на вашей ноде: позволяет измерять реальную пропускную способность и задержку именно до конкретного VPS без сторонних сервисов.\n\nВажно: страница теста скорости публикуется по HTTP без аутентификации — при открытом доступе сторонние пользователи могут расходовать трафик сервера; рекомендуется закрыть доступ через Caddy Manager (Basic Auth / IP allowlist) или VPN.",
      "author": "Dementia Team",
      "category": "network",
      "version": "1.0.3",
      "kind": "docker-service",
      "docker": {
        "image": "ghcr.io/librespeed/speedtest:6.3.2-alpine@sha256:59c88999a366d7a870b98bc9e5899c5b3888fe067205b1ef9097b3d0f34d22f3",
        "ports": [
          {
            "host": 8089,
            "container": 8080,
            "protocol": "tcp"
          }
        ],
        "env": {
          "MODE": "standalone",
          "WEBPORT": "8080"
        },
        "output": [
          {
            "label": "Страница теста",
            "value": "http://{{host}}:{{port}}"
          }
        ]
      },
      "changelog": [
        {
          "version": "1.0.3",
          "date": "2026-12-13",
          "changes": [
            "Образ закреплён по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тега в реестре."
          ]
        },
        {
          "version": "1.0.2",
          "date": "2026-12-12",
          "changes": [
            "В описание добавлено предупреждение о публикации теста скорости без аутентификации и возможном расходе трафика."
          ]
        },
        {
          "version": "1.0.1",
          "date": "2026-12-09",
          "changes": [
            "Заброшенный образ adolfintel/speedtest:latest заменён на поддерживаемый официальный ghcr.io/librespeed/speedtest:6.3.2-alpine с исправлениями XSS; у репозитория adolfintel/speedtest в Docker Hub нет версионных тегов.",
            "Порт контейнера приведён к актуальному WEBPORT=8080 официального образа LibreSpeed."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-01",
          "changes": [
            "Добавлен в официальный каталог плагинов.",
            "Режим standalone на порту 8089/tcp."
          ]
        }
      ]
    },
    {
      "id": "midnight-protocol",
      "name": "Midnight Protocol",
      "short_description": "Комплект из 9 инструментов безопасности: IoC-анализатор, разбор писем EML/MSG с QR, аудит Email Security и Security Headers, OSINT Hub, справочник портов, DataForge, LOLBAS и генератор Reverse Shell.",
      "description": "Midnight Protocol 2.0 — набор инструментов анализа угроз в изолированном read-only контейнере (вся обработка в оперативной памяти, ничего не пишется на диск).\n\nИнструменты:\n• IoC / Артефакты — проверка логов и архивов (sysdiagnose, bugreport, дампы) по базам Pegasus, Predator, TriangleDB, Candiru, Graphite, QuaDream с защитой от zip-бомб;\n• EML / MSG Analyzer — разбор писем: конверт, SPF/DKIM/DMARC, цепочка доставки, вложения с определением подмены типа по magic bytes, детекция QR-кодов (quishing), оценка фишинга 0–100 с объяснениями;\n• Email Security — аудит домена: SPF с подсчётом DNS lookups (лимит RFC 7208), DKIM с битностью ключей, DMARC, MTA-STS, TLS-RPT, BIMI, оценка A+..F;\n• Security Headers — сканер заголовков безопасности сайта (CSP, HSTS, cookies, TLS, утечки версий) с готовыми строками исправлений;\n• OSINT Hub — проверка IP/доменов/URL/хэшей: DNS, RDAP/WHOIS, TLS, редиректы, pivot-ссылки (SSRF-защита блокирует приватные адреса);\n• Port Lookup — справочник 6119 портов (cyberhunter.fr, CC BY 4.0) с рисками и рекомендациями по харденингу, экспорт CSV/JSON;\n• DataForge — локальный конструктор преобразований данных (аналог CyberChef): Base64/32/58/Hex, MD5/SHA-1/SHA-256/HMAC на чистом JS (работает даже по http://), XOR/RC4/ROT13, JWT, извлечение IoC, gzip — всё только в браузере;\n• LOLBAS Checker — мгновенная локальная проверка Windows-команд на LOLBins по базе LOLBAS Project;\n• Reverse Shell — генератор шаблонов для авторизованного тестирования с пресетами листенеров.\n\nИнтерфейс открывается на порту 8091/tcp по токену; поддерживаются command palette (Ctrl+K) с автоопределением индикаторов и переходы между инструментами (pivoting).",
      "author": "Dementia Team (форк Zero-Breach-Toolkit)",
      "category": "service",
      "version": "2.4.0",
      "kind": "runtime",
      "changelog": [
        {
          "version": "2.4.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений, дашборд-виджетом инстансов и согласованием loopback-доступа по умолчанию."
          ]
        },
        {
          "version": "2.3.5",
          "date": "2026-12-13",
          "changes": [
            "Для локального HTTP-режима показываются адрес 127.0.0.1 и команда SSH-туннеля"
          ]
        },
        {
          "version": "2.3.4",
          "date": "2026-12-13",
          "changes": [
            "Образ Caddy закреплён по SHA-256 digest вместо плавающего тега 2-alpine: установка и обновление разворачивают точно проверенный образ независимо от изменений тегов в реестре.",
            "Базовый образ python:3.12-slim в Dockerfile закреплён по digest — сборка серверного образа воспроизводима, обновления базы приходят через Dependabot."
          ]
        },
        {
          "version": "2.3.3",
          "date": "2026-12-12",
          "changes": [
            "Образ Midnight Protocol 2.0.2: автоматический fallback на IPv4 при таймауте/ошибке подключения к VirusTotal, понятные сообщения при таймауте/401/403/404/429 и отказ от 30-минутного кэширования временных сетевых ошибок VirusTotal.",
            "OSINT Lookup пропускает лишнюю HTTPS-проверку для доменов без A/AAAA-записей и выводит явное пояснение."
          ]
        },
        {
          "version": "2.3.2",
          "date": "2026-12-12",
          "changes": [
            "В интерфейс плагина добавлена карточка «API-ключ VirusTotal» (статус, сохранение в зашифрованном виде, удаление и опциональное немедленное применение на всех установленных нодах).",
            "Сохранение настройки web_bind_local при перезапуске, обновлении и смене режима доступа."
          ]
        },
        {
          "version": "2.3.1",
          "date": "2026-12-12",
          "changes": [
            "Закрыта уязвимость DNS rebinding TOCTOU в safe_fetch (подключение напрямую к проверенному IP с сохранением Host и TLS SNI).",
            "Переход safe_fetch на потоковое чтение с реальным ограничением max_body_bytes, вынос DNS-запросов из async event loop (asyncio.to_thread + короткие таймауты), ограничение пикселей/PDF-изображений и потоковое чтение upload.",
            "Контейнер Midnight Protocol 2.0.1: --cap-drop ALL, no-new-privileges, лимиты памяти/PID, локальный HTTP bind по умолчанию, передача ACCESS_TOKEN и VT_API_KEY через read-only файлы вместо docker env, CSP, Secure cookie за HTTPS, 303-редирект ?token= и rate limiting."
          ]
        },
        {
          "version": "2.3.0",
          "date": "2026-12-11",
          "changes": [
            "Выпуск DNS-01 сертификатов использует общий сервис ctx.tls панели (SDK v4) с сохранением встроенного ACME-клиента для обратной совместимости."
          ]
        },
        {
          "version": "2.2.6",
          "date": "2026-12-11",
          "changes": [
            "Добавлен переключатель режима доступа «По токену / Без токена (открытый)» — работает как при установке, так и на уже установленной ноде без перенастройки HTTPS."
          ]
        },
        {
          "version": "2.2.5",
          "date": "2026-12-11",
          "changes": [
            "Исправлено выравнивание иконок в кнопках и карточках (замена классов Tailwind, отсутствующих в CSS-сборке панели, на inline-flex/flex и штатные утилиты)."
          ]
        },
        {
          "version": "2.2.4",
          "date": "2026-12-09",
          "changes": [
            "Добавлен per-instance cooldown 60 секунд между ручными попытками включить HTTPS и выпустить ACME-сертификат: повторная попытка возвращает HTTP 429 с оставшимся временем ожидания и снижает риск упираться в rate-limit Let’s Encrypt."
          ]
        },
        {
          "version": "2.2.3",
          "date": "2026-12-09",
          "changes": [
            "Пер-инстансная копия токена Cloudflare больше не сохраняется в таблице плагина, когда используется токен из настроек панели; cf_token_enc гарантированно очищается при выключении HTTPS, удалении инстанса и teardown ноды."
          ]
        },
        {
          "version": "2.2.2",
          "date": "2026-12-08",
          "changes": [
            "Выпуск сертификата по DNS-01 перенесён на сторону панели (как в самой панели): полноценный ACME v2 клиент без внешних зависимостей сам находит зону Cloudflare, создаёт и удаляет TXT-записи и проходит проверку Let's Encrypt. Контейнер acme.sh на ноде больше не используется.",
            "Нода больше не обращается к Cloudflare или Let's Encrypt: панель выпускает сертификат и загружает cert/key на ноду по SSH, токен Cloudflare не покидает панель.",
            "Автопродление сертификата — фоновая задача панели (перевыпуск за 30 дней до истечения) вместо daemon-контейнера на ноде."
          ]
        },
        {
          "version": "2.2.1",
          "date": "2026-12-08",
          "changes": [
            "Улучшена диагностика выпуска по DNS-01: перед выпуском проверяется доступ токена Cloudflare к зоне домена и acme.sh получает точный CF_Zone_ID, при сбое в ошибку выводятся последние строки лога acme.sh.",
            "Валидация формата токена Cloudflare на стороне панели с понятной ошибкой (API Token Zone:DNS:Edit + Zone:Read, а не Global API Key или Secret Key Cloudflare R2); уточнены подсказки в интерфейсе."
          ]
        },
        {
          "version": "2.2.0",
          "date": "2026-12-08",
          "changes": [
            "Полностью убрано требование порта 80: в режиме без DNS-токена Caddy выпускает сертификат через TLS-ALPN-01 только на порту 443 (auto_https disable_redirects).",
            "Добавлен выпуск сертификата Let's Encrypt по DNS-01 (Cloudflare через neilpang/acme.sh): порты 80 и 443 не нужны, плагин автоматически подбирает свободный HTTPS-порт (443, 8443, 2053, 2083, 2087, 2096 или 8092–8199) и умеет использовать уже сохранённый токен Cloudflare из настроек панели."
          ]
        },
        {
          "version": "2.1.1",
          "date": "2026-12-08",
          "changes": [
            "Исправлена миграция с прежней docker-service версии (1.x / 2.0.0): перед проверкой порта 8091 автоматически останавливается и удаляется старый контейнер dementia-plg-midnight-protocol (и любые контейнеры с меткой dementia.plugin=midnight-protocol), переносится прежний ACCESS_TOKEN и очищается устаревшая запись в server_plugin_instances."
          ]
        },
        {
          "version": "2.1.0",
          "date": "2026-12-08",
          "changes": [
            "Переведён в формат runtime-плагина (server.mjs + client.mjs): управление установкой, перезапуском, обновлением образа и токеном доступа прямо из панели и со страницы ноды.",
            "Добавлен переход на HTTPS по домену с автоматическим выпуском и продлением сертификата Let's Encrypt через Caddy (проверка DNS A-записи, контроль конфликтов портов 80/443, откат обратно на HTTP с сохранением токена)."
          ]
        },
        {
          "version": "2.0.0",
          "date": "2026-12-08",
          "changes": [
            "Переход на собственный Docker-образ ghcr.io/ghostoftheeleven/midnight-protocol:2.0.0 (python:3.12-slim + libzbar0, non-root, read-only, код в /srv/midnight — монтирование /app/app.py старыми панелями безвредно).",
            "Полный SPA-интерфейс (Obsidian Linear): сайдбар, command palette Ctrl+K с автоопределением индикатора, pivoting между инструментами, тосты вместо alert.",
            "Новые серверные инструменты: EML/MSG Analyzer (quishing, подмена типов вложений, phishing_score), Email Security (SPF/DKIM/DMARC/MTA-STS/TLS-RPT/BIMI, оценка A+..F), Security Headers, OSINT Hub (SSRF-защита, RDAP, pivot-ссылки, опциональный VirusTotal), Port Lookup (6119 портов cyberhunter.fr, экспорт CSV/JSON).",
            "Новые браузерные инструменты: DataForge (локальный аналог CyberChef с чистыми JS-хэшами — работает по http://), LOLBAS Checker, Reverse Shell генератор.",
            "IoC-анализатор перенесён без изменений контракта /api/scan; обработка всех файлов по-прежнему только в оперативной памяти."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-02",
          "changes": [
            "Первый релиз форка Zero-Breach-Toolkit в виде изолированного веб-анализатора артефактов.",
            "Анализ архивов и логов в оперативной памяти (read-only контейнер + tmpfs, защита от zip-бомб, экспорт отчёта в JSON)."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/midnight-protocol/server.mjs",
        "server_sha256": "35d078c4c6aae9535963d2b78476d448a219ae440e2a929c2e058bf0cf5f54f6",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/midnight-protocol/client.mjs",
        "client_sha256": "7390c59604960de44a2751789c454170b2a6bc2a0befb89e965ce983c0e7a664"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "scheduler",
        "lifecycle",
        "tls",
        "secrets"
      ]
    },
    {
      "id": "caddy-manager",
      "name": "Caddy Manager",
      "short_description": "Единый Reverse Proxy (Caddy) с автовыпуском HTTPS (TLS-ALPN-01 / Cloudflare DNS-01) и автоподсказкой сервисов на ноде.",
      "description": "Развёртывает официальный Caddy (caddy:2.9.1-alpine) на выбранной ноде по SSH и управляет доменами и маршрутами обратного прокси прямо из панели.\n\nАвтоматически обнаруживает установленные на ноде веб-сервисы (PrivateBin, LibreSpeed, AdGuard Home, Midnight Protocol и др.) для подключения в 1 клик, поддерживает TLS-ALPN-01 и Cloudflare DNS-01 (через общий SDK панели), опциональную Basic Auth, IP allowlist, проверку DNS, zero-downtime caddy reload и просмотр логов.",
      "author": "Dementia Team",
      "category": "network",
      "version": "1.1.0",
      "kind": "runtime",
      "changelog": [
        {
          "version": "1.1.0",
          "date": "2026-12-13",
          "changes": [
            "Перевод на Plugin SDK v5 с явным списком минимальных разрешений и дашборд-виджетом активных маршрутов и истекающих TLS-сертификатов."
          ]
        },
        {
          "version": "1.0.3",
          "date": "2026-12-13",
          "changes": [
            "При смене домена DNS-01 без нового токена используется сохранённый токен маршрута"
          ]
        },
        {
          "version": "1.0.2",
          "date": "2026-12-13",
          "changes": [
            "Образ Caddy закреплён по SHA-256 digest: установка и обновление разворачивают точно проверенный образ независимо от изменений тега в реестре."
          ]
        },
        {
          "version": "1.0.1",
          "date": "2026-12-12",
          "changes": [
            "Автоматическая очистка файлов приватных ключей DNS-01 сертификатов на ноде при удалении маршрута или переходе на TLS-ALPN-01.",
            "Заблокированы служебные cloud metadata / link-local адреса (169.254.0.0/16, fe80::/10, metadata.google.internal) в качестве upstream."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-11",
          "changes": [
            "Первый релиз официального runtime-плагина Caddy Manager.",
            "Управление маршрутами Reverse Proxy, автообнаружение локальных сервисов, TLS-ALPN-01 и Cloudflare DNS-01 с автопродлением, Basic Auth, IP allowlist, проверка DNS, caddy reload и логи."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/caddy-manager/server.mjs",
        "server_sha256": "c6dcd049540fb3716946799a79f7cb4e1b76360e46d797cb1712e9bd455c231d",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/3cb78d82df20296ef384835f8e9da376778f6156/plugins/caddy-manager/client.mjs",
        "client_sha256": "d9c8e973b986fe5c348c51d216622b9f4b778a215f735d357484af4af7496f3c"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "telegram",
        "scheduler",
        "lifecycle",
        "tls",
        "secrets"
      ]
    },
    {
      "id": "sirena",
      "name": "Сирена",
      "short_description": "Мини-SIEM и углублённый мониторинг нод (SSH-переборы, auditd/exec, сеть, FIM, Docker) с активным реагированием.",
      "description": "Сирена (SIRENA — SIEM & Intrusion Response Engine for Node Audit) разворачивает на выбранных нодах лёгкий агент-коллектор по SSH с автоматической настройкой auditd (и мягким fallback на /proc при ограничениях ядра) и собирает подробную телеметрию безопасности в интерфейс панели.\n\nМониторинг: переборы и успешные входы SSH, sudo/su и смена учётных записей, запуск команд и подозрительных процессов (reverse shell, /tmp, deleted-бинарники), новые внешние подключения и слушающие порты, контроль целостности критичных файлов (FIM), события Docker, systemd, fail2ban и сканирование портов.\n\nКорреляция и реагирование: автоматические инциденты с маппингом MITRE ATT&CK, уведомления в Telegram, а также кнопки активного реагирования прямо из карточки события или инцидента — блокировка IP через nftables/iptables (на ноде или всех нодах, с TTL), завершение SSH-сессий и остановка подозрительных процессов.",
      "author": "Dementia Team",
      "category": "utility",
      "version": "1.3.0",
      "kind": "runtime",
      "provides": [
        "siem",
        "security",
        "monitoring"
      ],
      "changelog": [
        {
          "version": "1.3.0",
          "date": "2026-12-13",
          "changes": [
            "Аналитика за 1, 7 и 30 дней, общие IP на нескольких нодах, журнал действий с инцидентами и виджет открытых инцидентов. Требуется панель 0.3.1 с SDK v5."
          ]
        },
        {
          "version": "1.2.0",
          "date": "2026-12-13",
          "changes": [
            "Добавлены парсеры VPN и прокси-нод (Xray/VLESS Reality, AmneziaWG/WireGuard, Caddy/Traefik/HAProxy в Docker)",
            "Добавлен сбор логов Docker-сервисов (Stalwart Mail, AdGuard Home, RustDesk, Midnight Protocol и контейнерные БД)",
            "Расширены веб- и БД-парсеры: ModSecurity WAF, Nginx/Apache error.log и PHP-FPM, MongoDB, ClickHouse, FTP (vsftpd/ProFTPD/Pure-FTPd)",
            "Добавлены системные парсеры: PAM, подозрительные задачи cron/crontab, kernel OOM/segfault/модули ядра, ClamAV и всплески блокировок UFW/nftables/iptables"
          ]
        },
        {
          "version": "1.1.6",
          "date": "2026-12-13",
          "changes": [
            "Автообновление событий сохраняет текст, фокус и позицию курсора в поле фильтра"
          ]
        },
        {
          "version": "1.1.5",
          "date": "2026-12-13",
          "changes": [
            "Массовое реагирование на переборы SSH: сводная карточка обрабатывает все открытые инциденты разом, выбор галочками — частично, кнопка в карточке — по одному. Переустановка агента не требуется.",
            "Блокировка пакетами до 32 IP за одну SSH-операцию с индивидуальным подтверждением каждого IP на каждой ноде; инцидент закрывается только после подтверждения. Постоянные блокировки не укорачиваются временными, ошибки можно повторить одной кнопкой.",
            "Инциденты с успешным входом SSH после перебора, адресами из белого списка и неподтверждёнными блокировками остаются открытыми на ручную проверку. В карточке инцидента отображается история реагирования.",
            "Снятие блокировки по TTL и вручную помечается в базе только после успешного удаления правила на ноде."
          ]
        },
        {
          "version": "1.1.4",
          "date": "2026-12-13",
          "changes": [
            "После удаления и новой установки агента чтение событий начинается заново. Обновление без удаления сохраняет позицию чтения.",
            "Агент восстанавливает ID из журнала после аварийного завершения. Для обновления агента нажмите «Переустановить» на ноде без предварительного удаления.",
            "Сохранение настроек применяет конфигурацию на установленных агентах и сообщает, на каких нодах её не удалось применить.",
            "Исправлен формат JSON статуса. Пустые и повреждённые ответы больше не считаются успешной установкой или синхронизацией."
          ]
        },
        {
          "version": "1.1.3",
          "date": "2026-12-12",
          "changes": [
            "Active Response: расширена защита isProtectedIp на все непубличные/инфраструктурные сети + проверка локальных адресов и шлюза по умолчанию на ноде.",
            "kill-pid защищает критические системные демоны (sshd, dockerd, systemd, VPN, агента) и записывает снимок процесса в журнал.",
            "Добавлен retention и лимит записей для таблицы инцидентов plg_sirena_alerts, защита от CSV formula injection, строгая валидация событий ноды и санитизация CR/LF в Telegram."
          ]
        },
        {
          "version": "1.1.2",
          "date": "2026-12-12",
          "changes": [
            "Исправлена кнопка «Показать события» в карточке инцидента (и переходы по IP/категории из Обзора): фильтры теперь сохраняются при переключении вкладки и не сбрасываются.",
            "Добавлена фильтрация событий по инциденту (alert_id) и связь инцидентов с событиями на сервере — корректно работает в том числе для инцидентов без IP (FIM, suspicious_exec, новые порты, Docker) и для уже созданных инцидентов.",
            "На вкладке «События» при переходе из инцидента показывается баннер активного инцидента с быстрым возвратом к инцидентам и сбросом фильтра."
          ]
        },
        {
          "version": "1.1.1",
          "date": "2026-12-11",
          "changes": [
            "Исправлена ошибка ReferenceError (CATEGORY_LABELS → CAT_LABEL) в модальном окне исключений, из-за которой переставали откликаться кнопки «В работу», «Решён» и «В исключения».",
            "Добавлено закрытие модального окна исключений по клику на фон и пауза автообновления, пока открыта любая модалка."
          ]
        },
        {
          "version": "1.1.0",
          "date": "2026-12-11",
          "changes": [
            "Добавлен мониторинг WordPress и веб-серверов (Nginx, Apache, Caddy): перебор wp-login.php, атаки на xmlrpc.php, перечисление пользователей, SQLi/XSS/Path Traversal/RCE, сканеры (wpscan/sqlmap/nikto/nuclei), пробы .env/.git/wp-config и WordPress FIM (контроль wp-config.php, functions.php и обнаружение .php в wp-content/uploads).",
            "Добавлен мониторинг аутентификации БД и почтовых сервисов (PostgreSQL, MySQL/MariaDB, Redis, Postfix, Dovecot, Stalwart Mail).",
            "Добавлена система правил исключений (suppress_alerts / drop_event) с кнопкой «В исключения» прямо в карточках инцидентов и событий, автозакрытием совпадающих открытых инцидентов и управлением правилами во вкладке «Реагирование».",
            "Исправлена привязка полей формы настроек, отправка выбранных модулей при установке и убрана дублирующая панель вкладок."
          ]
        },
        {
          "version": "1.0.1",
          "date": "2026-12-11",
          "changes": [
            "Исправлена ошибка 500 при установке агента на ноду (корректные вызовы SDK ssh.sudo, events.log, live.notify и timeoutMs).",
            "Передача кода агента и конфигурации перенесена в stdin вместо переменной окружения командной строки (исключает лимит ARG_MAX)."
          ]
        },
        {
          "version": "1.0.0",
          "date": "2026-12-11",
          "changes": [
            "Первый релиз официального runtime-плагина Сирена (мини-SIEM для Linux-нод).",
            "Лёгкий Python 3 агент с автоустановкой auditd (и fallback на /proc + journald), кольцевым буфером и инкрементальным забором событий по SSH.",
            "Сбор SSH/Auth, execve и подозрительных команд, сетевых подключений и новых LISTEN-портов, FIM критичных файлов, Docker, systemd, fail2ban и port-scan.",
            "Движок корреляции (8 правил с MITRE ATT&CK), алерты в Telegram, 5-вкладочный интерфейс и кнопки активного реагирования (блок/разблок IP, сброс SSH-сессий, kill PID)."
          ]
        }
      ],
      "runtime": {
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/e6be045a6d8ff2603cda78a3036603bb98cf0386/plugins/sirena/server.mjs",
        "server_sha256": "fcc6fc51b60ed3b19bd06e7fc998910f009ff175dfdc7da86b1afedda0994003",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/e6be045a6d8ff2603cda78a3036603bb98cf0386/plugins/sirena/client.mjs",
        "client_sha256": "e78f1699175682534f75efe14613c34bd78b188a3afb61de0c1cfe26d4d34257"
      },
      "sdk_version": 5,
      "min_panel_version": "0.3.1",
      "permissions": [
        "db",
        "ssh",
        "telegram",
        "settings",
        "scheduler",
        "lifecycle"
      ]
    }
  ]
};
