#!/usr/bin/env bash
# Install monitoring or explicitly upgrade a registered Linux agent to management.
set +x
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
die() { echo "$*" >&2; exit 1; }

panel='' amd64='' arm64='' stdin=0 management=0 plugins=0 upgrade=0 updates=0
while (( $# )); do
  case "$1" in
    --panel) panel=${2%/}; shift 2 ;;
    --sha256-amd64) amd64=$2; shift 2 ;;
    --sha256-arm64) arm64=$2; shift 2 ;;
    --plugins) plugins=1; updates=1; shift ;;
    --management) management=1; upgrade=1; shift ;;
    --upgrade) upgrade=1; shift ;;
    --updates) updates=1; shift ;;
    --token-stdin) stdin=1; shift ;;
    *) die 'Неизвестный параметр установщика' ;;
  esac
done
[[ $panel =~ ^https://([a-zA-Z0-9._-]+|\[[a-fA-F0-9:]+\])(:[0-9]{1,5})?$ ]] || die 'Укажите HTTPS-адрес панели без пути'
case "$(uname -m)" in
  x86_64) arch=amd64; digest=$amd64 ;;
  aarch64|arm64) arch=arm64; digest=$arm64 ;;
  *) die 'Нужна архитектура amd64 или arm64' ;;
esac
[[ $digest =~ ^[0-9a-f]{64}$ ]] || die 'Не указан SHA-256 для архитектуры сервера'
[[ $EUID == 0 && -d /run/systemd/system ]] || die 'Установка требует root и systemd'
for tool in systemctl runuser getent curl sha256sum useradd install flock; do
  command -v "$tool" >/dev/null || die "Не найдена программа $tool"
done
exec 9>/run/velafall-agent-install.lock
flock -n 9 || die 'Установка уже выполняется'
user=velafall-agent
state=/var/lib/velafall-agent
binary=/usr/local/bin/velafall-agent
unit=/etc/systemd/system/velafall-agent.service
marker=/etc/velafall-agent.installed
helper=/usr/local/bin/velafall-agent-helper
helper_unit=/etc/systemd/system/velafall-agent-helper.service
helper_marker=/etc/velafall-agent-helper.installed
config=/etc/velafall-agent.d
service=velafall-agent-helper.service
task_socket=/etc/systemd/system/velafall-agent-tasks.socket
task_service=/etc/systemd/system/velafall-agent-tasks@.service
task_marker=/etc/velafall-agent-tasks.installed
workers=/etc/velafall-agent-workers
automatic=$workers/.automatic
if (( plugins )); then
  [[ -x /usr/bin/python3 ]] || die 'Для плагинов требуется Python 3'
  if [[ -e $workers || -L $workers ]]; then
    [[ -d $workers && ! -L $workers && $(stat -c %u:%a "$workers") == 0:711 ]] || die 'Проверьте права каталога исполнителей'
  fi
  echo 'Агент сможет устанавливать и обновлять официальные плагины с правами root.' >&2
fi
owned() {
  [[ -f $1 && ! -L $1 && $(stat -c %u "$1") == 0 ]] && (( (8#$(stat -c %a "$1") & 022) == 0 ))
}
if (( upgrade )); then
  (( management || updates )) || die 'Требуется --updates или --management'
  (( ! stdin )) || die 'При обновлении токен не нужен'
  if ! owned "$marker" || ! owned "$unit" || ! owned "$binary"; then die 'Не найдена штатная установка агента'; fi
  [[ -d $state && ! -L $state && -f $state/agent.json && ! -L $state/agent.json ]] || die 'Нет регистрации агента'
  if ! systemctl is-active --quiet "$user.service" || ! systemctl is-enabled --quiet "$user.service"; then die 'Запустите и включите агент перед обновлением'; fi
elif [[ -e $task_marker ]] && { systemctl is-active --quiet velafall-agent-tasks.socket || systemctl is-enabled --quiet velafall-agent-tasks.socket || compgen -G '/etc/velafall-agent-workers/*.sh' >/dev/null; }; then
  die 'Отключите обработчики плагинов перед повторной регистрацией'
elif [[ -e $helper_marker ]] && { systemctl is-active --quiet "$service" || systemctl is-enabled --quiet "$service"; }; then
  die 'Отключите помощник перед повторной регистрацией'
elif [[ ! -f $marker ]]; then
  for path in "$unit" "$binary" "$state"; do
    [[ ! -e $path && ! -L $path ]] || die "Уже существует $path"
  done
  if getent passwd "$user" >/dev/null || getent group "$user" >/dev/null || systemctl cat "$user.service" >/dev/null 2>&1; then
    die 'Обнаружена существующая учётная запись или служба агента'
  fi
elif systemctl is-active --quiet "$user.service" || systemctl is-enabled --quiet "$user.service"; then
  die 'Агент уже установлен. Повторная регистрация отменена'
fi

if [[ -e $automatic || -L $automatic ]]; then
  (( upgrade )) || die 'Отключите автоматическое управление перед повторной регистрацией'
  owned "$automatic" && [[ $(stat -c %a "$automatic") == 600 ]] || die 'Проверьте разрешение на плагины'
fi

if (( plugins || management )); then
  if owned "$task_marker"; then
    if ! owned "$helper_marker" || ! owned "$task_socket" || ! owned "$task_service"; then die 'Изменены файлы обработчика плагинов'; fi
  else
    for path in "$task_socket" "$task_service" "$task_marker" /run/velafall-agent-tasks.sock /etc/velafall-agent-workers; do
      [[ ! -e $path && ! -L $path ]] || die "Уже существует $path"
    done
    if systemctl cat velafall-agent-tasks.socket >/dev/null 2>&1 || systemctl cat velafall-agent-tasks@.service >/dev/null 2>&1; then
      die 'Служба обработчика плагинов уже существует'
    fi
  fi
  if owned "$helper_marker"; then
    if [[ ! -L $helper || $(readlink "$helper") != "$binary" ]] || ! owned "$helper_unit"; then die 'Изменены файлы помощника'; fi
    [[ -d $config && ! -L $config && $(stat -c %u:%a "$config") == 0:700 ]] || die 'Проверьте права конфигурации помощника'
  else
    for path in "$helper" "$helper_unit" "$helper_marker" "$config" /run/velafall-agent-helper.sock; do
      [[ ! -e $path && ! -L $path ]] || die "Уже существует $path"
    done
    if systemctl cat "$service" >/dev/null 2>&1; then die 'Служба помощника уже существует'; fi
  fi
fi

update_dir=/etc/velafall-agent-updates
update_unit=/etc/systemd/system/velafall-agent-update
if (( updates )); then
  if [[ -e $update_dir || -L $update_dir ]]; then
    [[ -d $update_dir && ! -L $update_dir && $(stat -c %u:%a "$update_dir") == 0:711 ]] || die 'Проверьте права каталога обновлений'
    for path in "$update_dir/request" "$update_dir/status"; do
      [[ ! -L $path && ( ! -e $path || ( -f $path && $(stat -c %u:%h "$path") == 0:1 ) ) ]] || die "Проверьте $path"
    done
  fi
  for path in "$update_unit.service" "$update_unit.timer"; do
    if [[ -e $path || -L $path ]]; then owned "$path" || die "Проверьте $path"; fi
  done
  echo 'Панель сможет запрашивать обновления агента из официальных релизов GitHub.' >&2
fi
tmp=$(mktemp -d /var/tmp/velafall-agent.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
curl -q --proto '=https' --fail --show-error --silent --connect-timeout 10 --max-time 120 \
  --max-filesize 33554432 --output "$tmp/agent" "$panel/api/agent/binaries/linux-$arch"
printf '%s  %s\n' "$digest" "$tmp/agent" | sha256sum -c - >/dev/null || die 'Неверный SHA-256 агента'

if (( ! upgrade )); then
  if (( stdin )); then
    IFS= read -r token || [[ -n $token ]]
  else
    IFS= read -rs -p 'Одноразовый токен приглашения: ' token </dev/tty
    echo >&2
  fi
  [[ $token =~ ^[0-9a-f]{64}$ ]] || die 'Неверный формат приглашения'
  if [[ ! -f $marker ]]; then
    useradd --system --user-group --home-dir "$state" --no-create-home --shell /usr/sbin/nologin "$user"
    id -u "$user" > "$marker"
  fi
fi
[[ $(id -u "$user") != 0 && $(id -u "$user") == "$(cat "$marker")" ]] || die 'Сменился владелец службы'
cat > "$tmp/unit" <<'UNIT'
[Unit]
Description=Velafall Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=velafall-agent
Group=velafall-agent
ExecStart=/usr/local/bin/velafall-agent run --state-dir /var/lib/velafall-agent
Restart=on-failure
RestartSec=10s
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/velafall-agent -/etc/velafall-agent-updates/request
ProtectHome=yes
PrivateDevices=yes
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
LockPersonality=yes

[Install]
WantedBy=multi-user.target
UNIT
if (( updates )); then
  if [[ ! -d $update_dir ]]; then mkdir -m 0711 "$update_dir"; fi
  install -m 0660 -o root -g "$user" /dev/null "$update_dir/request"
  rm -f -- "$update_dir/status"
  cat > "$tmp/update-unit" <<'UNIT'
[Unit]
Description=Velafall Agent verified release update
After=network-online.target

[Service]
Type=oneshot
User=root
ExecStart=/usr/local/bin/velafall-agent self-update
TimeoutStartSec=10min
UMask=0077
NoNewPrivileges=yes
ProtectHome=yes
PrivateTmp=yes
ProtectSystem=strict
ReadWritePaths=/usr/local/bin /etc/velafall-agent-updates /run
UNIT
  cat > "$tmp/update-timer" <<'UNIT'
[Unit]
Description=Velafall Agent release requests

[Timer]
OnActiveSec=1min
OnUnitInactiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
UNIT
  install -m 0644 "$tmp/update-unit" "$update_unit.service"
  install -m 0644 "$tmp/update-timer" "$update_unit.timer"
  systemctl daemon-reload
  systemctl enable --now velafall-agent-update.timer
fi
if (( upgrade && ! management && ! plugins )); then
  # Preserve monitoring-only installations without enabling privileged helpers.
  stage=$(mktemp -d /usr/local/bin/.velafall.XXXXXXXX)
  trap 'rm -rf -- "$tmp" "$stage"' EXIT
  cp -p "$binary" "$stage/old"
  cp -p "$unit" "$stage/old-unit"
  install -m 0755 "$tmp/agent" "$stage/new"
  install -m 0644 "$tmp/unit" "$unit"
  mv -fT "$stage/new" "$binary"
  # The running helper uses the same binary. Leave monitoring-only hosts unchanged.
  restart_agent_services() {
    systemctl daemon-reload || return 1
    if owned "$helper_marker"; then systemctl try-restart "$service" || return 1; fi
    systemctl restart "$user.service"
  }
  if ! restart_agent_services || ! sleep 1 || ! systemctl is-active --quiet "$user.service"; then
    mv -fT "$stage/old" "$binary"
    cp -p "$stage/old-unit" "$unit"
    restart_agent_services
    die 'Обновление не удалось, восстановлена предыдущая версия'
  fi
  echo 'Агент обновлён без изменения разрешений плагинов'
  exit 0
fi
if (( ! upgrade )); then
  install -d -m 0700 -o "$user" -g "$user" "$state"
  [[ -d /usr/local/bin ]] || install -d -m 0755 /usr/local/bin
  install -m 0755 "$tmp/agent" "$binary"
  install -m 0644 "$tmp/unit" "$unit"
  systemctl daemon-reload
  printf '%s\n' "$token" | runuser -u "$user" -- "$binary" enroll --panel "$panel" --state-dir "$state"
  unset token
  systemctl enable --now "$user.service"
  systemctl is-active --quiet "$user.service"
  echo 'Агент Velafall зарегистрирован и запущен'
fi
if (( management || plugins )); then
  cat > "$tmp/helper-unit" <<'UNIT'
[Unit]
Description=Velafall Agent plugin lifecycle helper
After=docker.service

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/velafall-agent-helper serve
ExecStopPost=/usr/bin/rm -f /run/velafall-agent-helper.sock
Restart=on-failure
RestartSec=10s
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/run
ReadOnlyPaths=/etc/velafall-agent.d
ProtectHome=yes
PrivateDevices=yes
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
CapabilityBoundingSet=CAP_CHOWN
RestrictAddressFamilies=AF_UNIX
LockPersonality=yes

[Install]
WantedBy=multi-user.target
UNIT
  # Manual mode keeps the socket disabled until root enables a worker.
  cat > "$tmp/task-socket" <<'UNIT'
[Unit]
Description=Velafall Agent plugin provisioning socket

[Socket]
ListenStream=/run/velafall-agent-tasks.sock
SocketUser=root
SocketGroup=velafall-agent
SocketMode=0660
Accept=yes
MaxConnections=2
RemoveOnStop=yes

[Install]
WantedBy=sockets.target
UNIT
  cat > "$tmp/task-service" <<'UNIT'
[Unit]
Description=Velafall Agent plugin task

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/velafall-agent-helper serve-task
StandardInput=socket
StandardOutput=socket
StandardError=null
RuntimeMaxSec=21min
TimeoutStopSec=5
LimitCORE=0
UNIT
  # Snapshots and staging stay on their respective filesystems for atomic rename.
  bin_stage=$(mktemp -d /usr/local/bin/.velafall.XXXXXXXX)
  unit_stage=$(mktemp -d /etc/systemd/system/.velafall.XXXXXXXX)
  trap 'rm -rf -- "$tmp" "$bin_stage" "$unit_stage"' EXIT
  cp -p "$binary" "$bin_stage/old"
  cp -p "$unit" "$unit_stage/old"
  install -m 0755 "$tmp/agent" "$bin_stage/new"
  install -m 0644 "$tmp/unit" "$unit_stage/new"
  install -m 0644 "$tmp/helper-unit" "$unit_stage/helper"
  install -m 0644 "$tmp/task-socket" "$unit_stage/socket"
  install -m 0644 "$tmp/task-service" "$unit_stage/service"
  previous_tasks=0
  if [[ -f $task_marker ]]; then
    previous_tasks=1
    cp -p "$task_socket" "$unit_stage/old-socket"
    cp -p "$task_service" "$unit_stage/old-service"
  fi
  previous=0 enabled=0 active=0
  if [[ -f $helper_marker ]]; then
    previous=1
    cp -p "$helper_unit" "$unit_stage/old-helper"
    if systemctl is-enabled --quiet "$service"; then enabled=1; fi
    if systemctl is-active --quiet "$service"; then active=1; fi
  fi
  was_active=0 was_enabled=0 auto_created=0
  if systemctl is-active --quiet velafall-agent-tasks.socket; then was_active=1; fi
  if systemctl is-enabled --quiet velafall-agent-tasks.socket; then was_enabled=1; fi
  # shellcheck disable=SC2329 # invoked by EXIT trap
  rollback() {
    trap - EXIT
    set +e
    echo 'Ошибка обновления. Восстанавливаем прежнюю службу.' >&2
    if (( auto_created )); then rm -f -- "$automatic"; fi
    if (( plugins && ! was_active )); then systemctl stop velafall-agent-tasks.socket; fi
    if (( plugins && ! was_enabled )); then systemctl disable velafall-agent-tasks.socket; fi
    systemctl stop "$service"
    if (( ! enabled )); then systemctl disable "$service"; fi
    mv -fT "$bin_stage/old" "$binary"
    mv -fT "$unit_stage/old" "$unit"
    if (( previous_tasks )); then
      mv -fT "$unit_stage/old-socket" "$task_socket"
      mv -fT "$unit_stage/old-service" "$task_service"
    else
      rm -f -- "$task_socket" "$task_service" "$task_marker"
      if (( plugins )); then rmdir "$workers" 2>/dev/null || true; fi
    fi
    if (( previous )); then
      mv -fT "$unit_stage/old-helper" "$helper_unit"
    else
      rm -f -- "$helper_unit" "$helper" "$helper_marker"
      rmdir "$config" 2>/dev/null || true
    fi
    systemctl daemon-reload
    if (( active )); then systemctl start "$service"; fi
    systemctl restart "$user.service"
    rm -rf -- "$tmp"
    rmdir "$bin_stage" "$unit_stage" 2>/dev/null || true
    exit 1
  }
  trap rollback EXIT
  if (( ! previous )); then
    mkdir -m 0700 "$config"
    ln -s "$binary" "$helper"
    printf '1\n' > "$helper_marker"
  fi
  mv -fT "$unit_stage/socket" "$task_socket"
  mv -fT "$unit_stage/service" "$task_service"
  if (( ! previous_tasks )); then printf '1\n' > "$task_marker"; fi
  mv -fT "$bin_stage/new" "$binary"
  mv -fT "$unit_stage/new" "$unit"
  mv -fT "$unit_stage/helper" "$helper_unit"
  systemctl daemon-reload
  systemctl enable "$service"
  systemctl restart "$service"
  for _ in {1..50}; do
    [[ -S /run/velafall-agent-helper.sock ]] && break
    sleep 0.1
  done
  [[ -S /run/velafall-agent-helper.sock ]] || die 'Помощник не создал сокет'
  if (( plugins )); then
    if [[ ! -d $workers ]]; then mkdir -m 0711 "$workers"; fi
    if [[ ! -f $automatic ]]; then
      auto_created=1
      printf '1\n' > "$automatic"
    fi
    systemctl enable --now velafall-agent-tasks.socket
    systemctl is-active --quiet velafall-agent-tasks.socket
  fi
  systemctl restart "$user.service"
  sleep 1
  systemctl is-active --quiet "$service"
  systemctl is-active --quiet "$user.service"
  trap 'rm -rf -- "$tmp" "$bin_stage" "$unit_stage"' EXIT
  if (( plugins )); then
    echo 'Управление официальными плагинами доступно из панели'
    exit 0
  fi
  echo 'Агент обновлён. Для разрешения контейнера используйте sudo velafall-agent-helper allow PLUGIN CONTAINER'
  exit 0
fi
