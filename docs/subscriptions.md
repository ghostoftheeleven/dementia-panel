# Подписки

Код — `server/src/routes/subscription.ts`, оформление — `services/subscription-settings.service.ts`,
лимиты — `services/subscription.service.ts`.

## Эндпоинт `GET /sub/:token`

Публичный, без авторизации; доступен по HTTP даже при включённом HTTPS (выданные ссылки не должны ломаться). Частота запросов с одного IP ограничена (`subscriptionIpLimiter`: 120 запросов в минуту, сверх лимита — 429).
- Неизвестный токен — 404, выключенный подписчик — 403.
- Истёк срок или исчерпан лимит — 200 с пустым списком и заголовками (приложение покажет срок/трафик).
- В подписку попадают клиенты подписчика с `enabled = 1`, `external = 0`, не `pending:` и не `blocked` владельцем,
  на нодах со статусом не `uninstalled` (временно недоступная нода не пропадает из приложения).
- Порядок — `servers.sub_order`, имя — `servers.sub_name` или имя сервера; при включённой проверке доступности из стран к имени добавляются
  пометки ` · 🇷🇺✅ 🇰🇿❌` ([probes.md](probes.md)).
- **Запасные порты.** У ноды AmneziaWG с применёнными запасными портами следом за основной записью идут записи `<имя> · порт N` —
  тот же конфиг с другим портом в `Endpoint` ([node-management.md](node-management.md#extra-ports)).
- **Мосты.** Если у подписчика задана страна (`subscribers.country`), а у ноды есть работающий мост в этой стране и он нужен (режим
  `always` или `auto` при недоступности ноды из страны), в конфигурации меняется только `Endpoint` — на адрес и порт моста, к имени
  добавляется ` · 🌉 🇷🇺`; ключи и параметры обфускации те же ([bridges.md](bridges.md)). Так во всех форматах.

## Форматы

С v0.3.38 браузерная страница использует оформление Velafall. Имена групп mihomo, ключи и ранее выданные ссылки сохранены.

Навигация в браузере (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document` и `Accept: text/html`)
без параметра `format` показывает HTML-страницу со статусом, сроком, трафиком, списком серверов и ссылками
на форматы, кнопки «Добавить в приложение» (ссылки-схемы `incy://`, `clashmi://`, `hiddify://`, `v2rayng://`, `happ://`, `streisand://`,
`shadowrocket://`, `sing-box://`, `sn://` (NekoBox), `flclash://`, `clash://`; список и сборка — `utils/app-links.ts`; приложения подбираются по
протоколам подписки, платформа пользователя определяется скриптом и ставится первой) и поле с ссылкой для копирования. Схемы Incy, Clash Mi и Hiddify сверены
с их документацией и исходниками, остальные — общепринятые формы, схему Happ (`happ://add/`) проверить по документации не удалось. Адрес в кнопках
и поле копирования — та же база ссылок, что выдаёт панель: резервный домен (`FailoverService.subscriptionBaseUrl`), иначе
`public_url` из настроек, иначе адрес запроса. Скрипт страницы (копирование, платформа) отдаётся файлом `/sub/page.js`, потому что CSP запрещает
встроенные скрипты. Распознанные клиенты mihomo сохраняют YAML, а явный параметр `format` сохраняет прежний выбор
формата даже в браузере. HTML не содержит клиентских конфигураций, не загружает внешние ресурсы и не кешируется.

| Формат | Как выбирается | Тело |
|---|---|---|
| Incy (по умолчанию) | `?format=awg`/`incy` или запрос, для которого не выбраны HTML, mihomo и v2ray | base64 смешанного списка `awg://<base64url(.conf)>#<имя>` и `vless://…#<имя>` ([спецификация](https://docs.incy.cc/en/subscription-format/)) |
| JSON Incy | `?format=json` | `{"type":"amneziawg","version":1,"servers":[…]}`; AWG — `{name,config}`, VLESS — `{name,protocol:"vless",link}` |
| mihomo | `?format=clash`/`mihomo` или UA `mihomo`, `clash-meta`, `clash-verge`, `flclash`, `clashmi`, `clash.party`, `koala-clash`, `clash-nyanpasu` | JSON (валидный YAML): AWG `type: wireguard` + `amnezia-wg-option`, VLESS `type: vless` + `reality-opts`, группа `Dementia` (и «Авто», см. ниже), `rules`: сначала DIRECT для IP-адресов AWG, затем правила [«Напрямую»](direct-routing.md), если включены, и `MATCH,Dementia` |
| Hiddify / sing-box | `?format=singbox`/`hiddify` или UA `Hiddify` | sing-box JSON: AWG в `endpoints` (`type: awg`, вложенный `awg`, `mtu_discovery: false`, `persistent_keepalive_interval: 25`, очищенные от статусов пробинга теги) и VLESS в `outbounds` (`type: vless`, `reality` / CDN), плюс группы `proxy` (`selector`) и `auto` (`urltest`, интервал `3m`, `idle_timeout: 30m`, если включено автопереключение); для чисто-AWG профиля отдаётся заголовок `ipv6-mode: ipv4_only`. Правила «Напрямую, мимо VPN» в профиль sing-box пока не добавляются |
| v2ray | `?format=v2ray` или UA `v2rayN`, `v2rayNG`, `Streisand`, `Happ`, `NekoBox` | base64 списка только `vless://…`; записи AWG пропускаются |

Правила DIRECT для IP-адресов AWG в начале mihomo-профиля обходят гонку `protect()` при запуске TUN в FlClash на Android
([FlClash #2966](https://github.com/chen08209/FlClash/issues/2966)): иначе пакеты AWG могут зациклиться в туннеле.
Доменные адреса нод эти правила не покрывают; адреса VLESS и CDN в них не добавляются. Если FlClash уже зациклился,
принудительно остановите и заново запустите приложение.

VLESS-ссылка имеет вид `vless://<uuid>@<host>:<port>?type=tcp&security=reality&pbk=…&fp=…&sni=…&sid=…&flow=…&encryption=none#<имя>`.
Публичный ключ Reality кодируется в base64url, `sid` — первый shortId ноды, пустой `flow` не добавляется. Клиенты VLESS без
`client_uuid` не попадают в подписку. Мост подменяет хост и порт VLESS так же, как `Endpoint` у AWG. С транспортом XHTTP в ссылку
добавляются `type=xhttp&path=…&host=…&mode=…` (mihomo — `network: xhttp` + `xhttp-opts`). Нода с включённым входом через CDN даёт вторую
запись `<имя> · CDN` (VLESS + XHTTP + TLS на адрес Cloudflare, без flow) — [vless.md](vless.md#cdn); мост её не меняет.

В `[Peer]` строка `PresharedKey` (в mihomo — `pre-shared-key`) пишется только если у клиента или сервера есть PSK.
`AllowedIPs = 0.0.0.0/0, ::/0` — намеренно (если администратор не включил [«Напрямую, мимо VPN»](direct-routing.md) для AWG; тогда IPv4 за вычетом выбранных сетей, `::/0` остаётся): у нод нет IPv6, и маршрут `::/0` в туннель не даёт IPv6-трафику клиента идти
мимо VPN (утечка реального адреса); так же настроены конфиги приложения AmneziaVPN. Не убирайте `::/0`.

### Автопереключение в mihomo

Если в подписке больше одной записи и включена настройка «Автопереключение в приложениях mihomo» (`clash_auto`, по умолчанию
включена; `settings.sub_clash_auto = '0'` — выключена), профиль содержит две группы:

- `Dementia` (`select`) — `Авто` первой, затем все ноды: пользователь по-прежнему может выбрать ноду вручную, и уже сделанный
  им выбор сохраняется;
- `Авто` (`url-test`) — приложение **параллельно проверяет все ноды** через саму ноду (`generate_204`, раз в 30 с,
  таймаут 3000 мс, `lazy: false`) и ведёт трафик через самую быструю рабочую; допуск `tolerance: 50` мс не даёт переключаться
  из-за незначительной разницы задержки. При обрыве текущей ноды перепроверка запускается сразу (`max-failed-times: 1`),
  поэтому соединение быстро переходит на другую работающую ноду.

Порядок подписки уже содержит нужный приоритет: мост в режиме `main` идёт перед запасной прямой записью ([bridges.md](bridges.md)),
вход VLESS через CDN — после прямого; при равной задержке (в пределах `tolerance`) `url-test` сохраняет текущий выбор и не гоняет
пользователя между адресами. Смысл группы — решение принимает приложение в сети пользователя, а не панель по проверкам из
дата-центров ([probes.md](probes.md)).
Прокси, названный как группа (`Авто`, `Dementia`), получает суффикс ` 2`. Incy, JSON и v2ray групп не имеют — там выбор за приложением.

### Приложения AWG по платформам

Справочник показывается в панели («Оформление подписки» и окно ссылки подписки пользователя); данные —
`client/src/awgClients.ts`. Проверено в декабре 2026 — при изменениях в приложениях обновляйте файл и эту таблицу.

| Платформа | По ссылке подписки | Только вручную (.conf / QR клиента) |
|---|---|---|
| Windows | **Incy**, **Hiddify**, **Clash Mi**, FlClash, FlClashX, Clash Verge Rev, Clash Party, Sparkle, Koala Clash, Clash Nyanpasu, Throne, Karing | AmneziaVPN, AmneziaWG, WireSock Secure Connect |
| macOS | **Incy**, **Hiddify**, **Clash Mi**, FlClash, FlClashX, Clash Verge Rev, Clash Party, Sparkle, Koala Clash, Clash Nyanpasu, Throne, Karing* | AmneziaVPN, AmneziaWG |
| Linux | **Incy**, **Hiddify**, FlClash, FlClashX, Clash Verge Rev, Clash Party, Sparkle, Koala Clash, Clash Nyanpasu, Throne, Karing | AmneziaVPN, amneziawg-tools (`awg-quick`) |
| iPhone / iPad | **Incy**, **Hiddify**, **Clash Mi**, Karing | AmneziaVPN, AmneziaWG, DefaultVPN |
| Android | **Incy**, **Hiddify**, **Clash Mi**, FlClash, FlClashX, Clash Meta for Android, Karing | AmneziaVPN, AmneziaWG, WG Tunnel |

- **Incy** доступен на iOS, Android, Windows, macOS и Linux (включая Apple TV / Android TV): принимает основную ссылку (`awg://`) и JSON-контейнер, поддерживает смешанные подписки AmneziaWG + VLESS и параметры AWG 3.x (`HeaderProtectionKey` и др.).
- **Hiddify** определяется по `User-Agent` (или `?format=singbox` / `?format=hiddify`) и получает sing-box JSON с `endpoints` `type: awg` и `outbounds` `type: vless` (полная поддержка AWG 3.x в свежем `hiddify-sing-box` v5).
- **Клиенты mihomo** (`Clash Mi`, `FlClash`, `FlClashX`, `Clash Verge Rev`, `Clash Party`, `Sparkle`, `Koala Clash`, `Clash Nyanpasu`, `Clash Meta for Android`) узнаются по User-Agent и получают YAML с `amnezia-wg-option` по основной ссылке (или `?format=clash`).
  AmneziaWG 3.x (`version: 3`, `header-protection-key`, `random-trailers`) — с ядра **mihomo 1.19.30**; старые сборки подключаются только к нодам 1.x. **Clash Mi** использует немодифицированное ядро `mihomo` и работает с AmneziaWG в том числе на iOS/macOS.
- **Throne (ex-NekoRay)** работает на форке `sing-box` с нативной поддержкой AWG 2.0–3.1 (`?format=singbox` или импорт `.conf` / `vpn://`).
- **Karing*** поддерживает AmneziaWG (AWG 2.0 на всех платформах; AWG 3.1 работает на Windows/Android/iOS, но на macOS пока открыт баг таймаута рукопожатия).
- AmneziaVPN поддерживает AWG 3.x с версии 5.0.1.5; **WireSock Secure Connect** (Windows) поддерживает AWG 3.x с v3.9.4.1+; **WG Tunnel** (Android) поддерживает AWG 2.0–3.1. Приложения из колонки «вручную» подписки по ссылке не принимают.
- Не подходят для AmneziaWG-подписок панели: Happ, v2rayN, v2rayNG, Streisand (получают только VLESS в формате `v2ray`).

### Приложения VLESS по платформам

HTML-страница подписки содержит ссылку на формат `v2ray` и этот список приложений. Они получают base64-список VLESS-ссылок
по основному адресу через распознавание User-Agent либо по `?format=v2ray`.

| Платформа | Приложения |
|---|---|
| Android | v2rayNG, Hiddify |
| iPhone / iPad | Streisand, Happ |
| Windows / macOS / Linux | Hiddify, v2rayN |

## Заголовки

| Заголовок | Источник |
|---|---|
| `Subscription-Userinfo` | `upload=total_rx; download=total_tx; total=traffic_limit; expire=unix` |
| `Profile-Title` | `base64:` + шаблон названия (`{user}` → имя), обрезка до 25 символов |
| `Profile-Update-Interval` | Часы (1–168, по умолчанию 12) |
| `Profile-Description`, `Announce` | `base64:` (объявление до 200 символов). Если включена проверка доступности из стран ([probes.md](probes.md)), к описанию добавляется строка с пояснением |
| `Announce-Url`, `Support-Url`, `Profile-Web-Page-Url` | URL, нормализованные в ASCII (`URL.href`) |
| `Support-Email`, `Sort-Order` (`ping`/`name`/`none`), `Hide-Url: 1` | Как есть |
| `Content-Disposition` | `contentDisposition('inline', '<имя>.txt|yaml')` |

**Только ASCII в заголовках** — иначе Node.js бросает `ERR_INVALID_CHAR`.

## Оформление

Страница «Оформление подписки» (`SubscriptionSettingsView.tsx`), API `GET/PUT /api/subscription-settings`
(`{ settings, servers: [{id, sub_name, sub_order}] }`). Значения хранятся в `settings` с префиксом `sub_`.
Данные запрашиваются только при первом открытии раздела; затем `PluginWorkspaceView` оставляет страницу смонтированной
и скрывает её при переходе в другой раздел того же плагина, чтобы несохранённый черновик не пропадал. Черновик живёт
только в памяти текущего рабочего места плагина: в браузерное хранилище не записывается и при переключении на другой
плагин сбрасывается (в `App.tsx` рабочее место монтируется с `key` по `plugin.id`).

## Лимиты подписчиков

`traffic_limit` (байты) и `expire_at`. `SubscriptionService.refreshSuspension` (фоновая задача) выставляет
`suspended`, после чего клиенты подписчика снимаются с нод синхронизацией. Трафик подписчика — сумма по его клиентам.
Полный проход без `subscriberId` читает суммы одним запросом `GROUP BY subscriber_id`, а не запросом на каждого
подписчика; подписчик без клиентов считается нулевым использованием. Точечный пересчёт `refreshSuspension(subscriberId)`
по-прежнему использует `getUsage(subscriberId)`. Аналогично полный пересчёт партнёров в `PartnerService.refreshSuspension`
агрегирует трафик и число клиентов одним запросом `GROUP BY partner_id`.

## Сброс ссылки

`POST /api/subscribers/:id/reset-token` меняет токен **и перевыпускает ключи всех клиентов** подписчика (для нод
партнёра клиент создаётся заново). Иначе тот, кто скачал старую подписку, сохранил бы доступ.

## Публичный адрес

Ссылки строятся от резервного домена (`subscription_url` в `GET /api/settings`), иначе от `settings.public_url` или
`window.location.origin` (настройка в «Безопасность → Настройки панели»). Настройки подгружаются при каждом обновлении
данных — включение резервного домена и смена публичного адреса отражаются в ссылках без перезагрузки страницы.

Кнопка «Диагностика» запрашивает GET /api/subscribers/:id/diagnostics. Ответ содержит причины ограничения подписки, остаток лимита (null без лимита), состояние каждой привязки, признаки ожидающих изменений, время последней синхронизации и основной маршрут по BridgeService.routesFor. Токены, адреса, ключи и конфиги не передаются. Это оценка по сохранённым данным без подключения к ноде. Список отображается страницами по 50 пользователей, поиск охватывает весь загруженный список.

### Напоминания подписчику

В оформлении подписки можно указать пороги по сроку (1–365 дней) и расходу трафика (1–100%). Ноль отключает соответствующий порог, по умолчанию оба выключены. При запросе ссылки панель вычисляет оставшийся срок с округлением вверх и процент по сумме отправленного и полученного трафика. Если нет даты или лимита, соответствующего напоминания нет.

Сообщение видно на HTML-странице и передаётся при обновлении профиля в Announce. Если вместе с объявлением получится больше 200 символов, объявление сохраняется, а напоминание добавляется в начало Profile-Description. Тексты заголовков передаются в base64. Показ зависит от приложения. Уведомления администратора работают независимо.

История оформления включает поля профиля и пороги напоминаний. Подстановка в форму не меняет порядок нод, их названия и правила прямого доступа. Для применения нужна кнопка «Сохранить».

### Корзина тарифов

После удаления шаблон 30 дней доступен администратору в «Тарифы → Корзина за 30 дней». Привязка пользователей снимается при удалении. Восстановление однократное, с новым ID и при необходимости новым именем. Лимиты и сроки пользователей остаются прежними. Недоступные по сроку снимки очищаются при следующем удалении.
