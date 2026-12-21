#!/usr/bin/env bash
# Install the read-only monitoring agent on a Linux host with systemd.
set +x
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
die() { echo "$*" >&2; exit 1; }

panel='' amd64='' arm64='' stdin=0
while (( $# )); do
  case "$1" in
    --panel) panel=${2%/}; shift 2 ;;
    --sha256-amd64) amd64=$2; shift 2 ;;
    --sha256-arm64) arm64=$2; shift 2 ;;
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
if [[ ! -f $marker ]]; then
  for path in "$unit" "$binary" "$state"; do
    [[ ! -e $path && ! -L $path ]] || die "Уже существует $path"
  done
  if getent passwd "$user" >/dev/null || getent group "$user" >/dev/null || systemctl cat "$user.service" >/dev/null 2>&1; then
    die 'Обнаружена существующая учётная запись или служба агента'
  fi
elif systemctl is-active --quiet "$user.service" || systemctl is-enabled --quiet "$user.service"; then
  die 'Агент уже установлен. Повторная регистрация отменена'
fi

tmp=$(mktemp -d /var/tmp/velafall-agent.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
curl -q --proto '=https' --fail --show-error --silent --connect-timeout 10 --max-time 120 \
  --max-filesize 33554432 --output "$tmp/agent" "$panel/api/agent/binaries/linux-$arch"
printf '%s  %s\n' "$digest" "$tmp/agent" | sha256sum -c - >/dev/null || die 'Неверный SHA-256 агента'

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
[[ $(id -u "$user") != 0 && $(id -u "$user") == "$(cat "$marker")" ]] || die 'Сменился владелец службы'
install -d -m 0700 -o "$user" -g "$user" "$state"
[[ -d /usr/local/bin ]] || install -d -m 0755 /usr/local/bin
install -m 0755 "$tmp/agent" "$binary"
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
install -m 0644 "$tmp/unit" "$unit"
systemctl daemon-reload
printf '%s\n' "$token" | runuser -u "$user" -- "$binary" enroll --panel "$panel" --state-dir "$state"
unset token
systemctl enable --now "$user.service"
systemctl is-active --quiet "$user.service"
echo 'Агент Velafall зарегистрирован и запущен'
