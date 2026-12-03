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
  schema_version: 1,
  name: 'Официальный каталог Dementia',
  description: 'Базовые официальные плагины, поставляемые вместе с панелью.',
  plugins: [
    {
      id: 'amneziawg',
      name: 'AmneziaWG',
      short_description: 'VPN-ноды AmneziaWG 1.x / 3.x, подписки, мосты и импорт из AmneziaVPN.',
      description:
        'Полная поддержка протокола AmneziaWG: развёртывание контейнеров amneziawg-go по SSH, параметры обфускации 3.x (Jc/Jmin/Jmax, S1–S4, H1–H4, I1–I5, защита заголовков), горячая синхронизация пиров, запасные UDP-порты, импорт существующих нод и ключей vpn://, автообновляемые подписки (Incy, mihomo), мосты-ретрансляторы и партнёрский доступ.',
      author: 'Dementia Team',
      category: 'vpn',
      version: '2.0.0',
      kind: 'runtime',
      provides: ['vpn', 'subscribers', 'subscription', 'bridges', 'partners'],
      changelog: [
        {
          version: '2.0.0',
          date: '2026-12-03',
          changes: [
            'AmneziaWG полностью перенесён во внешний runtime-плагин: установка нод, блокировка удаления и экран нод поставляются бандлами server.mjs и client.mjs.',
          ],
        },
        {
          version: '1.2.2',
          date: '2026-12-02',
          changes: [
            'Схема AmneziaWG для Hiddify сверена с исходным кодом hiddify-sing-box (option/awg.go): параметры обфускации перенесены во вложенный объект `awg`, поля `h1`–`h4` передаются строками, PSK в `peers` — полем `preshared_key`, добавлены доп. параметры AWG 3.x.',
          ],
        },
        {
          version: '1.2.1',
          date: '2026-12-02',
          changes: [
            'Исправлен формат sing-box JSON для Hiddify: ноды AmneziaWG (`type: "awg"`) перенесены из `outbounds` в корневой массив `endpoints` (синтаксис sing-box 1.13+ / `hiddify-sing-box`).',
          ],
        },
        {
          version: '1.2.0',
          date: '2026-12-02',
          changes: [
            'Добавлен формат подписок sing-box JSON для Hiddify (?format=singbox / ?format=hiddify и автоопределение по User-Agent) с поддержкой AmneziaWG (type: awg) и VLESS Reality.',
            'Hiddify добавлен в список поддерживаемых клиентов подписок AmneziaWG на всех платформах; обновлены deep-link кнопки на странице подписки.',
          ],
        },
        {
          version: '1.1.0',
          date: '2026-12-02',
          changes: [
            'Актуализирован справочник клиентов с поддержкой подписок AmneziaWG (Incy для iOS/Android/Windows/macOS/Linux, FlClash / FlClashX, Clash Verge Rev, Clash Party, Clash Meta for Android).',
            'Добавлено аварийное удаление моста из панели — позволяет удалить зависший мост без подключения по SSH и без предварительного снятия каскада XHTTP.',
          ],
        },
        {
          version: '1.0.0',
          date: '2026-12-01',
          changes: [
            'Выделен в официальный плагин из базовой поставки панели.',
            'Поддержка AmneziaWG 1.x и 3.x, запасных портов, мостов, подписок и автообновлений образа.',
          ],
        },
      ],
    },
    {
      id: 'vless-reality',
      name: 'VLESS Reality',
      short_description: 'VPN-ноды Xray VLESS + Reality (TCP / XHTTP) и вход через Cloudflare CDN.',
      description:
        'Развёртывание контейнеров Xray (VLESS + Reality) по SSH: подбор сайтов маскировки SNI, генерация ключей и shortId, транспорт TCP и XHTTP, опциональный вход через Cloudflare CDN, выдача в общих подписках и клиентах.',
      author: 'Dementia Team',
      category: 'vpn',
      version: '2.0.0',
      kind: 'runtime',
      provides: ['vpn', 'subscribers', 'subscription', 'bridges', 'partners'],
      changelog: [
        {
          version: '2.0.0',
          date: '2026-12-03',
          changes: [
            'VLESS Reality полностью перенесён во внешний runtime-плагин: установка Xray, подбор сайтов маскировки SNI, блокировка удаления и экран нод поставляются бандлами server.mjs и client.mjs.',
          ],
        },
        {
          version: '1.0.0',
          date: '2026-12-01',
          changes: [
            'Выделен в официальный плагин из базовой поставки панели.',
            'Поддержка Reality TCP/XHTTP, подбора SNI и входа через Cloudflare CDN.',
          ],
        },
      ],
    },
    {
      id: 'rustdesk',
      name: 'RustDesk Server',
      short_description: 'Собственный сервер удалённого рабочего стола (hbbs + hbbr) на любой ноде.',
      description:
        'Развёртывает официальный RustDesk Server (ID-сервер hbbs и Relay-сервер hbbr) на выбранной ноде по SSH с автозапуском, проверкой состояния и выдачей ID/Relay-адресов и публичного ключа. Приватный ключ остаётся только на ноде.',
      author: 'Dementia Team',
      category: 'service',
      version: '2.0.0',
      kind: 'runtime',
      changelog: [
        {
          version: '2.0.0',
          date: '2026-12-03',
          changes: [
            'RustDesk Server полностью перенесён во внешний runtime-плагин: серверная и клиентская части загружаются из официального репозитория с проверкой SHA-256.',
          ],
        },
      ],
    },
    {
      id: 'privatebin',
      name: 'PrivateBin',
      short_description: 'Шифрованный обмен текстом и паролями со сквозным шифрованием в браузере.',
      description:
        'Минималистичный self-hosted сервис для безопасной передачи паролей, ключей и конфигураций: шифрование происходит в браузере (сервер не видит текст), поддерживаются одноразовые ссылки «удалить после прочтения». Работает в одном лёгком контейнере (~15 МБ ОЗУ).',
      author: 'Dementia Team',
      category: 'utility',
      version: '1.0.0',
      kind: 'docker-service',
      docker: {
        image: 'privatebin/nginx-fpm-alpine:stable',
        ports: [{ host: 8088, container: 8080, protocol: 'tcp' }],
        output: [
          { label: 'Веб-адрес', value: 'http://{{host}}:{{port}}' },
        ],
      },
      changelog: [
        {
          version: '1.0.0',
          date: '2026-12-01',
          changes: [
            'Первый декларативный Docker-плагин в официальном каталоге.',
            'Запуск в изолированном контейнере на порту 8088/tcp.',
          ],
        },
      ],
    },
    {
      id: 'librespeed',
      name: 'LibreSpeed',
      short_description: 'Тест реальной скорости канала, пинга и джиттера до выбранной ноды.',
      description:
        'Лёгкий self-hosted Speedtest прямо на вашей ноде: позволяет измерять реальную пропускную способность и задержку именно до конкретного VPS без сторонних сервисов.',
      author: 'Dementia Team',
      category: 'network',
      version: '1.0.0',
      kind: 'docker-service',
      docker: {
        image: 'adolfintel/speedtest:latest',
        ports: [{ host: 8089, container: 80, protocol: 'tcp' }],
        env: { MODE: 'standalone' },
        output: [
          { label: 'Страница теста', value: 'http://{{host}}:{{port}}' },
        ],
      },
      changelog: [
        {
          version: '1.0.0',
          date: '2026-12-01',
          changes: [
            'Добавлен в официальный каталог плагинов.',
            'Режим standalone на порту 8089/tcp.',
          ],
        },
      ],
    },
    {
      id: 'midnight-protocol',
      name: 'Midnight Protocol',
      short_description: 'Форк Zero-Breach-Toolkit: веб-анализатор загружаемых логов и архивов на следы шпионского ПО (IoC) по IP сервера.',
      description:
        'Форк открытого проекта Zero-Breach-Toolkit (github.com/interplains/Zero-Breach-Toolkit), адаптированный для запуска на вашем сервере в виде защищённой веб-страницы.\n\n' +
        'После установки на ноду открывается веб-анализатор на порту 8091/tcp с доступом по одноразовому токену: пользователь загружает в браузере логи или архивы (sysdiagnose iPhone, bugreport/logcat Android, дампы DNS/сети, .zip/.tar/.txt/.json/.plist/.ips), а контейнер в оперативной памяти (без записи на диск, --read-only) проверяет их по открытым IoC-базам (Pegasus, Predator, Graphite, Candiru, TriangleDB, QuaDream) и эвристикам, выдавая отчёт с экспортом в JSON.',
      author: 'Dementia Team (форк Zero-Breach-Toolkit)',
      category: 'service',
      version: '1.0.0',
      kind: 'docker-service',
      docker: {
        image: 'python:3.12-alpine',
        ports: [{ host: 8091, container: 8091, protocol: 'tcp' }],
        env: {
          PORT: '8091',
          ACCESS_TOKEN: '{{secret:16}}',
        },
        command: ['python3', '/app/app.py'],
        script_url: 'https://raw.githubusercontent.com/ghostoftheeleven/dementia-plugins/main/plugins/midnight-protocol/app.py',
        read_only: true,
        output: [
          { label: 'Веб-анализатор', value: 'http://{{host}}:{{port}}/?token={{env.ACCESS_TOKEN}}' },
          { label: 'Токен доступа', value: '{{env.ACCESS_TOKEN}}' },
        ],
      },
      changelog: [
        {
          version: '1.0.0',
          date: '2026-12-02',
          changes: [
            'Первый релиз форка Zero-Breach-Toolkit в виде изолированного веб-анализатора артефактов.',
            'Анализ архивов и логов в оперативной памяти (read-only контейнер + tmpfs, защита от zip-бомб, экспорт отчёта в JSON).',
          ],
        },
      ],
    },
  ],
};
