#!/bin/bash
# Общая подготовка контейнера для проверок install.sh (подключается через source из in-container.sh и migration-*.sh):
# копия исходников в /work, подставные systemctl и docker, утилиты для проверок.

mkdir -p /work && cd /src && tar cf - --exclude=node_modules --exclude=.git --exclude=dist --exclude=data . | tar xf - -C /work
# Исходники, как у клона обычного пользователя, не принадлежат root (так же в CI) — install.sh работает от root
chown -R 1000:1000 /work

# --- подставной systemctl: запоминает вызовы и запускает/останавливает службу по unit-файлу ---
cat > /usr/local/bin/systemctl <<'SHIM'
#!/bin/bash
echo "systemctl $*" >> /var/log/systemctl-shim.log
# Служба называется velafall.service; у версий до v0.1.4 — demension.service (новая создаёт её как псевдоним)
UNIT=/etc/systemd/system/velafall.service
[ -f "$UNIT" ] || UNIT=/etc/systemd/system/dementia.service
[ -f "$UNIT" ] || UNIT=/etc/systemd/system/demension.service
stop_panel() {
  pkill -f "dist/index.js" 2>/dev/null || true
  for _ in {1..100}; do
    if ! pgrep -f "dist/index.js" >/dev/null; then return 0; fi
    sleep 0.1
  done
  return 1
}
case "$1" in
  stop) stop_panel || exit 1 ;;
  restart|start)
    if { [ "${2:-}" = "velafall.service" ] || [ "${2:-}" = "dementia.service" ] || [ "${2:-}" = "demension.service" ]; } && [ -f "$UNIT" ]; then
      stop_panel || exit 1
      WD=$(sed -n 's/^WorkingDirectory=//p' "$UNIT")
      ENVF=$(sed -n 's/^EnvironmentFile=//p' "$UNIT")
      EXEC=$(sed -n 's/^ExecStart=//p' "$UNIT")
      # setsid: служба не должна зависеть от терминала, из которого её запустили (в проверках интерактивного режима это pty)
      (cd "$WD" && set -a && . "$ENVF" && set +a && umask 077 && setsid nohup $EXEC >> /var/log/velafall.log 2>&1 < /dev/null &)
    fi ;;
  is-active) pgrep -f "dist/index.js" >/dev/null; exit $? ;;
esac
exit 0
SHIM
chmod +x /usr/local/bin/systemctl

# --- подставной docker: на «сервере» уже есть контейнер приложения Amnezia ---
cat > /usr/local/bin/docker <<'SHIM'
#!/bin/bash
if [ "$1" = "ps" ]; then
  echo "amnezia-awg (amneziavpn/amnezia-awg:latest)"
  echo "amnezia-xray (amneziavpn/amnezia-xray:latest)"
fi
exit 0
SHIM
chmod +x /usr/local/bin/docker

export DEBIAN_FRONTEND=noninteractive
# В образе noble индексы security.ubuntu.com и пакеты иногда расходятся (404).
# Оставляем noble-security и подписи Ubuntu, используем общий архив для всех suites.
sed -i 's|http://security.ubuntu.com/ubuntu|http://archive.ubuntu.com/ubuntu|g' /etc/apt/sources.list.d/ubuntu.sources || exit 1
printf '%s\n' 'Acquire::Retries "3";' 'Acquire::http::No-Cache "true";' > /etc/apt/apt.conf.d/90-harness
apt-get update -qq --error-on=any || exit 1
apt-get install -y -qq iproute2 netcat-openbsd ca-certificates >/dev/null || exit 1
sed -i 's|http://archive.ubuntu.com/ubuntu|https://archive.ubuntu.com/ubuntu|g' /etc/apt/sources.list.d/ubuntu.sources || exit 1
# Python нужен драйверу псевдотерминала и пакету NodeSource. При рассинхронизации
# реплики повторяем только подготовку, а не проверяемую установку панели.
prepare_python() {
  local attempt
  for attempt in 1 2 3 4; do
    if apt-get update -qq --error-on=any && apt-get install -y -qq python3 >/dev/null; then
      return 0
    fi
    echo "Попытка $attempt: не удалось подготовить Python в Ubuntu" >&2
    [ "$attempt" = 4 ] || sleep $((attempt * 5))
  done
  return 1
}
prepare_python || exit 1

# grep -q с pipefail ненадёжен: найдя строку, grep выходит сразу, и пишущая сторона конвейера (echo большого вывода, sed)
# получает SIGPIPE — проверка «проваливается», хотя строка есть. grep_q дочитывает ввод до конца.
grep_q() { grep "$@" > /dev/null; }

section() { echo; echo "################ $*"; }
fail() { echo "ТЕСТ ПРОВАЛЕН: $*"; FAILED=1; }
FAILED=0
