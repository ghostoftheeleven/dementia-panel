/**
 * Единый формат плагинов Dementia Panel и встроенный «Официальный каталог Dementia».
 * Тот же JSON-формат используется для сторонних репозиториев (catalog.json).
 */

export type PluginCategory = 'vpn' | 'service' | 'network' | 'utility';
export type PluginKind = 'builtin' | 'docker-service' | 'runtime';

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
      "version": "2.1.2",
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
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/1ff74e176838efa4fba592edd08b06b2c176da8c/plugins/amneziawg/server.mjs",
        "server_sha256": "cff1444e373689d78621839904d136ec3eb3cd2037311475155c192508137e5d",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/1ff74e176838efa4fba592edd08b06b2c176da8c/plugins/amneziawg/client.mjs",
        "client_sha256": "18353133c520726a52198a10f3153d91349c0263170090c6cdb310adda914c51"
      }
    },
    {
      "id": "vless-reality",
      "name": "VLESS Reality",
      "short_description": "VPN-ноды Xray VLESS + Reality (TCP / XHTTP) и вход через Cloudflare CDN.",
      "description": "Развёртывание контейнеров Xray (VLESS + Reality) по SSH: подбор сайтов маскировки SNI, генерация ключей и shortId, транспорт TCP и XHTTP, опциональный вход через Cloudflare CDN, выдача в общих подписках и клиентах.",
      "author": "Dementia Team",
      "category": "vpn",
      "version": "2.1.3",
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
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/vless-reality/server.mjs",
        "server_sha256": "c31d93b350426e1a6d8ef5049685a935c510abbbf9bcb50392a68330ac23eeef",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/vless-reality/client.mjs",
        "client_sha256": "821dac18eb01e503164bb5875a990cd94d0feb343b26fbf4b1a07243537f88ec"
      }
    },
    {
      "id": "rustdesk",
      "name": "RustDesk Server",
      "short_description": "Собственный сервер удалённого рабочего стола (hbbs + hbbr) на любой ноде.",
      "description": "Развёртывает официальный RustDesk Server (ID-сервер hbbs и Relay-сервер hbbr) на выбранной ноде по SSH с автозапуском, проверкой состояния и выдачей ID/Relay-адресов и публичного ключа. Приватный ключ остаётся только на ноде.",
      "author": "Dementia Team",
      "category": "service",
      "version": "2.0.2",
      "kind": "runtime",
      "changelog": [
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
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/rustdesk/server.mjs",
        "server_sha256": "f9ecc5dfc44a7075cc047bedbf3abc827a6c25b5e801c37e4f586ad9da9e8f86",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/rustdesk/client.mjs",
        "client_sha256": "abee787052169b57981e976bb20234fcb0a4cbf115c6b099be63acc7fd94b234"
      }
    },
    {
      "id": "adguard-home",
      "name": "AdGuard Home",
      "short_description": "Сетевой DNS-блокировщик рекламы и трекеров на любой ноде с автонастройкой, статистикой и управлением защитой.",
      "description": "Развёртывает официальный AdGuard Home на выбранной ноде по SSH: автоматически освобождает порт 53 от DNSStubListener (systemd-resolved) с полным откатом при удалении, генерирует и шифрует пароль администратора без открытия незащищённого мастера настройки, настраивает фаервол, показывает живую статистику запросов/блокировок и позволяет включать или приостанавливать DNS-защиту прямо из панели.",
      "author": "Dementia Team",
      "category": "network",
      "version": "1.1.0",
      "kind": "runtime",
      "changelog": [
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
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/1ff74e176838efa4fba592edd08b06b2c176da8c/plugins/adguard-home/server.mjs",
        "server_sha256": "19872366467b82430d76a9797ffeb7870470115ce424abe55e0f4bfb34ba0632",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/1ff74e176838efa4fba592edd08b06b2c176da8c/plugins/adguard-home/client.mjs",
        "client_sha256": "9e126a268d83fcb17c8195b5ef26b6520b5ba24b780543bdd32a32f31f278d3b"
      }
    },
    {
      "id": "stalwart-mail",
      "name": "Stalwart Mail",
      "short_description": "Корпоративный почтовый сервер Stalwart (SMTP/IMAP/JMAP, zstd-сжатие и дедупликация вложений, S3) + опциональная веб-почта SnappyMail.",
      "description": "Развёртывает официальный Stalwart Mail Server на выбранной ноде по SSH (порты 25, 143, 465, 587, 993, 4190 и веб-админка) с опциональной лёгкой веб-почтой SnappyMail.\n\nПоддерживает автоматическое zstd-сжатие и дедупликацию писем/вложений, подключение внешнего S3-хранилища (Cloudflare R2, Backblaze B2, MinIO, Yandex S3), генерацию и проверку DNS-записей (A/MX/SPF/DMARC/PTR), проверку исходящего порта 25 у хостера и безопасное хранение начального пароля администратора в зашифрованном виде.",
      "author": "Dementia Team",
      "category": "service",
      "version": "1.3.1",
      "kind": "runtime",
      "changelog": [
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
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/stalwart-mail/server.mjs",
        "server_sha256": "aba14b760761dd5117a5db03047aabc3274516d7669640bcc9862b9f89f70ec1",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/stalwart-mail/client.mjs",
        "client_sha256": "c123940b8e74f7ad86ca909df213f3ecf735665cc4850a0e5d52b46ab7d94c94"
      }
    },
    {
      "id": "privatebin",
      "name": "PrivateBin",
      "short_description": "Шифрованный обмен текстом и паролями со сквозным шифрованием в браузере.",
      "description": "Минималистичный self-hosted сервис для безопасной передачи паролей, ключей и конфигураций: шифрование происходит в браузере (сервер не видит текст), поддерживаются одноразовые ссылки «удалить после прочтения». Работает в одном лёгком контейнере (~15 МБ ОЗУ).\n\nВажно: контейнер слушает открытый HTTP без TLS. Шифрование содержимого выполняется на клиенте, но для защиты веб-сессии от MITM рекомендуется HTTPS-прокси или доступ через VPN.",
      "author": "Dementia Team",
      "category": "utility",
      "version": "1.0.1",
      "kind": "docker-service",
      "docker": {
        "image": "privatebin/nginx-fpm-alpine:2.1.1-alpine3.25",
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
        ]
      },
      "changelog": [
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
      "description": "Лёгкий self-hosted Speedtest прямо на вашей ноде: позволяет измерять реальную пропускную способность и задержку именно до конкретного VPS без сторонних сервисов.",
      "author": "Dementia Team",
      "category": "network",
      "version": "1.0.1",
      "kind": "docker-service",
      "docker": {
        "image": "ghcr.io/librespeed/speedtest:6.3.2-alpine",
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
      "version": "2.2.4",
      "kind": "runtime",
      "changelog": [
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
        "server_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/midnight-protocol/server.mjs",
        "server_sha256": "08328fa2dbec35ea440e87bd260b2081b060bc89e4221eb49a0ed2c9d89dea4a",
        "client_url": "https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/34771a1fa288cd6c8d4ed606b7a28c116a0b7dc8/plugins/midnight-protocol/client.mjs",
        "client_sha256": "a14db48c8209a21eca2af762a36c86d020a22a6c7b98ae2e9cf83f7b1a408336"
      }
    }
  ]
};
