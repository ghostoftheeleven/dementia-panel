#!/bin/bash
set -euo pipefail
umask 077

MODE="${RUSTDESK_MODE:-}"
RELAY_HOST="${RUSTDESK_RELAY_HOST:-}"
RUSTDESK_DIR=/opt/dementia-rustdesk
IMAGE=rustdesk/rustdesk-server:latest
HBBS=dementia-rustdesk-hbbs
HBBR=dementia-rustdesk-hbbr
LABEL_KEY=io.dementia-panel.managed
LABEL_VALUE=rustdesk
MARKER="$RUSTDESK_DIR/dementia.env"

if [ "$EUID" -ne 0 ]; then
  echo "Ошибка: скрипт должен выполняться с правами root (sudo)!" >&2
  exit 1
fi

case "$MODE" in
  install|status|remove) ;;
  *) echo "Ошибка: неизвестная операция RustDesk" >&2; exit 1 ;;
esac

container_exists() {
  docker container inspect "$1" >/dev/null 2>&1
}

container_managed() {
  [ "$(docker container inspect --format "{{ index .Config.Labels \"$LABEL_KEY\" }}" "$1" 2>/dev/null || true)" = "$LABEL_VALUE" ]
}

check_container_names() {
  for name in "$HBBS" "$HBBR"; do
    if container_exists "$name" && ! container_managed "$name"; then
      echo "Ошибка: контейнер $name существует, но не принадлежит панели." >&2
      exit 1
    fi
  done
}

state_value() {
  local value
  value=$(sed -n "s/^$1=//p" "$RUSTDESK_DIR/firewall-state" 2>/dev/null | head -n 1 || true)
  case "$value" in 1) printf '1' ;; *) printf '0' ;; esac
}

set_state() {
  local key="$1" value="$2" file="$RUSTDESK_DIR/firewall-state"
  if [ -f "$file" ]; then
    sed "/^${key}=/d" "$file" > "$file.new"
  else
    : > "$file.new"
  fi
  printf '%s=%s\n' "$key" "$value" >> "$file.new"
  chmod 600 "$file.new"
  mv -f "$file.new" "$file"
}

open_firewall() {
  if command -v ufw >/dev/null 2>&1; then
    if ! ufw status 2>/dev/null | awk 'NR > 2 {print $1}' | grep -Fxq '21115:21117/tcp'; then
      ufw allow 21115:21117/tcp >/dev/null
      set_state ufw_tcp_added 1
    fi
    if ! ufw status 2>/dev/null | awk 'NR > 2 {print $1}' | grep -Fxq '21116/udp'; then
      ufw allow 21116/udp >/dev/null
      set_state ufw_udp_added 1
    fi
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    if ! firewall-cmd --permanent --query-port=21115-21117/tcp >/dev/null 2>&1; then
      firewall-cmd --permanent --add-port=21115-21117/tcp >/dev/null
      set_state firewalld_tcp_added 1
    fi
    if ! firewall-cmd --permanent --query-port=21116/udp >/dev/null 2>&1; then
      firewall-cmd --permanent --add-port=21116/udp >/dev/null
      set_state firewalld_udp_added 1
    fi
    firewall-cmd --reload >/dev/null
  fi
}

close_firewall() {
  if command -v ufw >/dev/null 2>&1; then
    if [ "$(state_value ufw_tcp_added)" = 1 ]; then ufw --force delete allow 21115:21117/tcp >/dev/null 2>&1 || true; fi
    if [ "$(state_value ufw_udp_added)" = 1 ]; then ufw --force delete allow 21116/udp >/dev/null 2>&1 || true; fi
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    if [ "$(state_value firewalld_tcp_added)" = 1 ]; then firewall-cmd --permanent --remove-port=21115-21117/tcp >/dev/null 2>&1 || true; fi
    if [ "$(state_value firewalld_udp_added)" = 1 ]; then firewall-cmd --permanent --remove-port=21116/udp >/dev/null 2>&1 || true; fi
    firewall-cmd --reload >/dev/null 2>&1 || true
  fi
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1; then
    docker info >/dev/null 2>&1 || { echo "Ошибка: Docker не запущен на ноде." >&2; exit 1; }
    return
  fi
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -y </dev/null
    apt-get install -y ca-certificates curl </dev/null
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y ca-certificates curl dnf-plugins-core </dev/null >/dev/null 2>&1 || true
  elif command -v yum >/dev/null 2>&1; then
    yum install -y ca-certificates curl yum-utils </dev/null >/dev/null 2>&1 || true
  fi
  curl -fsSL https://get.docker.com | sh
  if command -v systemctl >/dev/null 2>&1; then systemctl enable --now docker </dev/null 2>/dev/null || true; fi
  docker info >/dev/null 2>&1 || { echo "Ошибка: Docker установлен, но не запущен." >&2; exit 1; }
}

public_key() {
  if [ -f "$MARKER" ] && grep -Fxq 'managed_by=dementia-panel-rustdesk' "$MARKER" && [ -s "$RUSTDESK_DIR/id_ed25519.pub" ]; then
    tr -d '\r\n' < "$RUSTDESK_DIR/id_ed25519.pub"
  else
    printf '%s' '-'
  fi
}

case "$MODE" in
  install)
    [ -n "$RELAY_HOST" ] || { echo "Ошибка: адрес relay-сервера не задан." >&2; exit 1; }
    if [ -e "$RUSTDESK_DIR" ] && { [ ! -f "$MARKER" ] || ! grep -Fxq 'managed_by=dementia-panel-rustdesk' "$MARKER"; }; then
      echo "Ошибка: каталог $RUSTDESK_DIR существует, но не принадлежит панели." >&2
      exit 1
    fi
    if command -v docker >/dev/null 2>&1; then check_container_names; fi
    ensure_docker
    check_container_names
    echo "Загрузка официального образа RustDesk Server..."
    if command -v timeout >/dev/null 2>&1; then
      timeout -s TERM -k 30 1080 docker pull "$IMAGE"
    else
      docker pull "$IMAGE"
    fi
    mkdir -p "$RUSTDESK_DIR"
    chmod 700 "$RUSTDESK_DIR"
    printf 'managed_by=dementia-panel-rustdesk\nimage=%s\n' "$IMAGE" > "$MARKER.new"
    chmod 600 "$MARKER.new"
    mv -f "$MARKER.new" "$MARKER"
    [ -f "$RUSTDESK_DIR/firewall-state" ] || printf 'ufw_tcp_added=0\nufw_udp_added=0\nfirewalld_tcp_added=0\nfirewalld_udp_added=0\n' > "$RUSTDESK_DIR/firewall-state"
    chmod 600 "$RUSTDESK_DIR/firewall-state"
    open_firewall
    for name in "$HBBS" "$HBBR"; do
      if container_exists "$name"; then docker rm -f "$name" >/dev/null; fi
    done
    docker run -d --name "$HBBR" --label "$LABEL_KEY=$LABEL_VALUE" --label io.dementia-panel.component=hbbr --restart always --network host -v "$RUSTDESK_DIR:/root" "$IMAGE" hbbr >/dev/null
    docker run -d --name "$HBBS" --label "$LABEL_KEY=$LABEL_VALUE" --label io.dementia-panel.component=hbbs --restart always --network host -v "$RUSTDESK_DIR:/root" "$IMAGE" hbbs -r "$RELAY_HOST:21117" >/dev/null
    for _ in $(seq 1 30); do
      if [ -s "$RUSTDESK_DIR/id_ed25519.pub" ] && [ "$(docker inspect -f '{{.State.Running}}' "$HBBS" 2>/dev/null || true)" = true ] && [ "$(docker inspect -f '{{.State.Running}}' "$HBBR" 2>/dev/null || true)" = true ]; then
        key=$(public_key)
        [ "$key" != '-' ] || { echo "Ошибка: не найден публичный ключ RustDesk." >&2; exit 1; }
        chmod 600 "$RUSTDESK_DIR/id_ed25519" 2>/dev/null || true
        chmod 644 "$RUSTDESK_DIR/id_ed25519.pub"
        printf '%s\n%s\n' '---DEMENTIA_RUSTDESK_OK---' "$key"
        exit 0
      fi
      sleep 1
    done
    echo "Ошибка: контейнеры RustDesk не запустились. Журнал hbbs:" >&2
    docker logs --tail 30 "$HBBS" 2>&1 || true
    exit 1
    ;;
  status)
    if ! command -v docker >/dev/null 2>&1; then
      printf '%s\n' '---DEMENTIA_RUSTDESK_STATUS---' 'hbbs=missing' 'hbbr=missing' "public_key=$(public_key)" '---END_DEMENTIA_RUSTDESK_STATUS---'
      exit 0
    fi
    docker info >/dev/null 2>&1 || { echo "Ошибка: Docker не запущен на ноде." >&2; exit 1; }
    check_container_names
    for name in "$HBBS" "$HBBR"; do
      if container_managed "$name"; then
        if [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null || true)" = true ]; then state=running; else state=stopped; fi
      else
        state=missing
      fi
      if [ "$name" = "$HBBS" ]; then hbbs_state=$state; else hbbr_state=$state; fi
    done
    printf '%s\n' '---DEMENTIA_RUSTDESK_STATUS---' "hbbs=$hbbs_state" "hbbr=$hbbr_state" "public_key=$(public_key)" '---END_DEMENTIA_RUSTDESK_STATUS---'
    ;;
  remove)
    if command -v docker >/dev/null 2>&1; then
      docker info >/dev/null 2>&1 || { echo "Ошибка: Docker не запущен на ноде." >&2; exit 1; }
      check_container_names
      for name in "$HBBS" "$HBBR"; do
        if container_managed "$name"; then docker rm -f "$name" >/dev/null; fi
      done
    fi
    if [ -f "$MARKER" ] && grep -Fxq 'managed_by=dementia-panel-rustdesk' "$MARKER"; then
      close_firewall
      rm -rf "$RUSTDESK_DIR"
    fi
    printf '%s\n' '---DEMENTIA_RUSTDESK_REMOVED---'
    ;;
esac
