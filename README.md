# Dementia Panel

Лёгкая self-hosted панель управления Linux-серверами по SSH — **без установки агентов**.  
По умолчанию панель собирает статистику серверов (ЦП, ОЗУ, диск, графики истории и уведомления в Telegram), а весь дополнительный функционал — **AmneziaWG**, **VLESS Reality**, **RustDesk Server** и сторонние сервисы — подключается через встроенный **Каталог плагинов**.

---

## Установка одной командой

Поддерживаются **Ubuntu**, **Debian** и **AlmaLinux** (x86_64). Node.js и зависимости установятся автоматически.

```bash
curl -sSL https://raw.githubusercontent.com/ghostoftheeleven/dementia-panel/main/install.sh | sudo bash
```

**Windows** (Windows 10/11 или Server 2016+, x64; PowerShell от имени администратора — см. [docs/windows.md](docs/windows.md)):

```powershell
Invoke-WebRequest -UseBasicParsing https://raw.githubusercontent.com/ghostoftheeleven/dementia-panel/main/install.ps1 -OutFile "$env:TEMP\dementia-install.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\dementia-install.ps1"
```

**Что сделает установщик:**
1. Установит Node.js, соберёт панель и создаст службу `systemd` (`dementia.service`).
2. Спросит порт (по умолчанию `3001`) и откроет его в фаерволе, если он активен.
3. Сгенерирует случайные **логин и пароль администратора** и выведет их в консоль **один раз** — сохраните их.

> **Автоматическая установка без вопросов:**
> ```bash
> curl -sSL https://raw.githubusercontent.com/ghostoftheeleven/dementia-panel/main/install.sh | sudo PANEL_PORT=3001 bash
> ```
> Свои учётные данные можно передать через `PANEL_USER` и `PANEL_PASSWORD`.

---

## Первые шаги

1. **Откройте панель** по адресу `http://<IP-вашего-сервера>:3001` и войдите с выданными логином и паролем.
2. **Добавьте первый сервер** в разделе **«Серверы → + Нода»** (IP и SSH-доступ) — панель сразу начнёт собирать статистику ЦП, ОЗУ и диска.
3. **Установите нужные плагины** в разделе **«Плагины»**:
   - **AmneziaWG** — VPN-ноды AmneziaWG 3.x, подписки, мосты и импорт из AmneziaVPN.
   - **VLESS Reality** — VPN-ноды Xray VLESS + Reality (TCP/XHTTP, вход через CDN Cloudflare).
   - **RustDesk Server** — собственный сервер удалённого рабочего стола (ID + Relay).
   - **Сторонние плагины** — подключайте свои репозитории по URL каталога и ставьте Docker-сервисы в один клик.

*(Если вы обновляете уже работающую панель, ноды AmneziaWG и VLESS автоматически перейдут на плагинную схему; работающий RustDesk Server не остановится — после обновления официального каталога один раз нажмите «Обновить» у плагина RustDesk, чтобы подключить его внешнюю runtime-версию.)*

---

## Что есть в панели

### Базовое ядро
- **Мониторинг серверов без агентов:** нагрузка ЦП, занятая и свободная ОЗУ/ПЗУ, графики истории (`1ч / 6ч / 24ч / 7д`) и предупреждения в Telegram при перегрузке (> 90%).
- **Каталог плагинов:** официальные плагины, подключение сторонних репозиториев по URL, страничка каждого плагина с историей версий.
- **Безопасность:** 2FA (TOTP + коды восстановления), HTTPS (Let's Encrypt / Cloudflare / свой сертификат), гостевой режим, fail2ban, журнал событий.
- **Обслуживание:** зашифрованные резервные копии (Яндекс Диск, Google Drive), учёт провайдеров и напоминания об оплате, перенос панели на другой сервер.

### Официальные плагины
- **AmneziaWG:** полная обфускация 3.x, горячая синхронизация, импорт существующих контейнеров и ключей `vpn://`, автообновляемые подписки (Incy, mihomo), мосты-ретрансляторы, партнёрский доступ.
- **VLESS Reality:** Xray + Reality, подбор сайтов маскировки, XHTTP и вход через Cloudflare CDN.
- **RustDesk Server:** развёртывание `hbbs` + `hbbr` на любой ноде с выдачей ID, Relay и публичного ключа.

---

## Обновление и управление

- **Обновление из интерфейса:** при выходе новой версии в сайдбаре появится кнопка **«Обновить vX.Y.Z»** — панель сама сделает бэкап БД, обновится и откатится при сбое.
- **Обновление из терминала:** повторно запустите ту же команду установки (данные и пароли сохранятся).
- **Перенос на другой сервер:** в прежней панели откройте *«Безопасность → Перенос панели»*, получите код и на новом сервере запустите ту же команду установки (выберите пункт «Перенос»).

### Полезные команды на сервере

```bash
systemctl status dementia      # Статус панели
systemctl restart dementia     # Перезапуск
journalctl -u dementia -f      # Логи в реальном времени

# Сбросить пароль администратора (выдаст новый случайный один раз):
cd /opt/dementia-panel && node server/dist/cli/reset-admin.js
```

> ⚠️ Секреты (SSH-доступы, токены) зашифрованы ключом `data/secret.key`. При ручном бэкапе сохраняйте весь каталог `data/`.

---

## Документация и разработка

Локальный запуск для разработки:

```bash
git clone https://github.com/ghostoftheeleven/dementia-panel.git
cd dementia-panel
npm install --prefix server && npm install --prefix client
npm run dev:server   # Бэкенд :3001
npm run dev:client   # Фронтенд :3000
```

Подробная документация по подсистемам:

| Раздел | Файл |
|---|---|
| Плагины и формат сторонних репозиториев | [docs/plugins.md](docs/plugins.md) |
| Архитектура и база данных | [docs/architecture.md](docs/architecture.md), [docs/database.md](docs/database.md) |
| Ноды, мониторинг, VLESS, RustDesk | [docs/node-management.md](docs/node-management.md), [docs/vless.md](docs/vless.md) |
| Подписки, мосты, партнёры | [docs/subscriptions.md](docs/subscriptions.md), [docs/bridges.md](docs/bridges.md), [docs/partners.md](docs/partners.md) |
| Безопасность, HTTPS, Cloudflare, перенос | [docs/security.md](docs/security.md), [docs/cloudflare.md](docs/cloudflare.md), [docs/migration.md](docs/migration.md) |
| HTTP API и история версий | [docs/api.md](docs/api.md), [CHANGELOG.md](CHANGELOG.md) |
