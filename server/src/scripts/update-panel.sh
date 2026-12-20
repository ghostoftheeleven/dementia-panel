#!/usr/bin/env bash
# Обновление панели из интерфейса (docs/releases.md). Запускается панелью через systemd-run отдельной службой
# velafall-update: install.sh останавливает velafall.service, и процесс обновления не должен остановиться вместе с ней.
#
#   update-panel.sh КАТАЛОГ_ПАНЕЛИ КАТАЛОГ_СОСТОЯНИЯ ВЕРСИЯ ТЕКУЩАЯ_ВЕРСИЯ
#
# 1. Скачивает тег релиза и берёт install.sh из него (новая версия сама знает, как себя установить).
# 2. Запускает install.sh без терминала с PANEL_UPDATE_REF=ВЕРСИЯ: резервная копия БД, сборка, перезапуск, проверка запуска.
#    Логин, пароль, порт, .env и данные не меняются — как при обновлении из терминала.
# 3. Если установка не удалась после смены кода — откат: прежний коммит, БД из проверенной резервной копии этого
#    обновления, прежние dist/node_modules без обращения в сеть (при их отсутствии — сборка), запуск.
# Состояние — КАТАЛОГ_СОСТОЯНИЯ/status.json (его читает панель), журнал — update.log там же.
set -uo pipefail

INSTALL_DIR="$1"
STATE_DIR="$2"
TARGET="$3"
FROM="$4"

STATUS_FILE="$STATE_DIR/status.json"
LOG_FILE="$STATE_DIR/update.log"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
VERSION_RE='^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$'

if ! [[ "$TARGET" =~ $VERSION_RE ]]; then echo "Некорректная версия: $TARGET" >&2; exit 2; fi
if ! [[ "$FROM" =~ $VERSION_RE ]]; then FROM="unknown"; fi

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
umask 077

write_status() { # write_status СОСТОЯНИЕ "сообщение" — сообщения только из этого файла, без кавычек и переводов строк
  local finished="null"
  if [ "$1" != running ]; then finished="\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\""; fi
  printf '{"state":"%s","from":"%s","to":"%s","started_at":"%s","finished_at":%s,"message":"%s"}\n' \
    "$1" "$FROM" "$TARGET" "$STARTED_AT" "$finished" "$2" > "$STATUS_FILE.tmp"
  mv -f "$STATUS_FILE.tmp" "$STATUS_FILE"
}

: > "$LOG_FILE"
exec >> "$LOG_FILE" 2>&1 < /dev/null
write_status running "Обновление до $TARGET"
echo "=== Обновление панели $FROM → $TARGET ($STARTED_AT)"

git_() { git -c safe.directory="$INSTALL_DIR" -C "$INSTALL_DIR" "$@"; }

# Каталог данных панели: VELAFALL_DATA_DIR (или прежнее DEMENSION_DATA_DIR) из server/.env, как читает server/src/config.ts.
# Относительный путь считается от каталога панели. Без этого откат БД молча «успешно» завершался бы при вынесенном каталоге.
panel_data_dir() {
  local value dir="$INSTALL_DIR/data"
  if [ -f "$INSTALL_DIR/server/.env" ]; then
    value="$(awk '
      { sub(/^[[:space:]]*(export[[:space:]]+)?/, "") }
      /^(VELAFALL|DEMENTIA|DEMENSION)_DATA_DIR[[:space:]]*=/ {
        rank = /^VELAFALL_/ ? 3 : /^DEMENTIA_/ ? 2 : 1
        if (rank >= best) { best = rank; sub(/^[^=]*=[[:space:]]*/, ""); value = $0 }
      }
      END { print value }
    ' "$INSTALL_DIR/server/.env")"
    value="${value%$'\r'}"
    value="${value#\"}"; value="${value%\"}"
    value="${value#\'}"; value="${value%\'}"
    if [ -n "$value" ]; then
      case "$value" in
        /*) dir="$value" ;;
        *) dir="$INSTALL_DIR/$value" ;;
      esac
    fi
  fi
  printf '%s' "$dir"
}
DATA_DIR="$(panel_data_dir)"

panel_port() { # порт из server/.env (по умолчанию 3001)
  local port
  port="$(sed -n 's/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}PORT[[:space:]]*=[[:space:]]*\([0-9]\{1,5\}\).*/\2/p' "$INSTALL_DIR/server/.env" 2>/dev/null | head -n1)"
  printf '%s' "${port:-3001}"
}

panel_up() { # ждёт ответа /api/health до 60 секунд
  local port
  port="$(panel_port)"
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

service_name() { # velafall.service; до v0.1.4 служба называлась demension.service (install.sh мог не дойти до её замены)
  if systemctl cat velafall.service >/dev/null 2>&1; then echo velafall.service; else echo demension.service; fi
}

ensure_running() { # панель не должна остаться остановленной
  local service
  service="$(service_name)"
  if ! systemctl is-active --quiet "$service"; then systemctl start "$service" || true; fi
}

# Снимок прежней работающей сборки, который install.sh делает до npm ci/сборки. Благодаря ему откат не зависит
# от сети: npm ci в момент отката мог бы повторить ту же ошибку, из-за которой обновление уже не установилось.
RUNTIME_BACKUP_DIR="$DATA_DIR/update-runtime"
runtime_backup_complete() {
  [ -f "$RUNTIME_BACKUP_DIR/complete" ] &&
    [ -f "$RUNTIME_BACKUP_DIR/server-dist/index.js" ] &&
    [ -f "$RUNTIME_BACKUP_DIR/client-dist/index.html" ] &&
    [ -d "$RUNTIME_BACKUP_DIR/server-node_modules" ] &&
    [ -n "$(ls -A "$RUNTIME_BACKUP_DIR/server-node_modules" 2>/dev/null)" ]
}

copy_tree_verified() { # copy_tree_verified ИСТОЧНИК НАЗНАЧЕНИЕ — сначала полная копия рядом, затем замена
  local src="$1" dst="$2" tmp old
  tmp="${dst}.restore-new"
  old="${dst}.restore-old"
  rm -rf "$tmp" "$old"
  if ! cp -a "$src" "$tmp"; then
    rm -rf "$tmp"
    return 1
  fi
  if [ -e "$dst" ] || [ -L "$dst" ]; then
    if ! mv "$dst" "$old"; then
      rm -rf "$tmp"
      return 1
    fi
  fi
  if mv "$tmp" "$dst"; then
    rm -rf "$old"
    return 0
  fi
  if [ -e "$old" ] || [ -L "$old" ]; then mv "$old" "$dst" 2>/dev/null || true; fi
  rm -rf "$tmp"
  return 1
}

restore_runtime_backup() {
  runtime_backup_complete || return 1
  copy_tree_verified "$RUNTIME_BACKUP_DIR/server-dist" "$INSTALL_DIR/server/dist" &&
    copy_tree_verified "$RUNTIME_BACKUP_DIR/client-dist" "$INSTALL_DIR/client/dist" &&
    copy_tree_verified "$RUNTIME_BACKUP_DIR/server-node_modules" "$INSTALL_DIR/server/node_modules"
}

verify_db_backup_manifest() { # verify_db_backup_manifest КАТАЛОГ БАЗА ОТМЕТКА — файлы, размеры и SHA-256 из манифеста
  local backup_dir="$1" db_name="$2" stamp="$3" manifest first file size hash extra actual_size actual_hash seen_main=false count=0
  manifest="$backup_dir/$db_name.$stamp.complete"
  [ -f "$manifest" ] || return 1
  IFS= read -r first < "$manifest" || return 1
  [ "$first" = "dementia-db-backup-v1" ] || return 1
  while read -r file size hash extra; do
    [ -n "${file:-}" ] || continue
    [ -z "${extra:-}" ] || return 1
    case "$file" in
      "$db_name.$stamp"|"$db_name-wal.$stamp"|"$db_name-shm.$stamp") ;;
      *) return 1 ;;
    esac
    [ -f "$backup_dir/$file" ] || return 1
    [[ "$size" =~ ^[0-9]+$ ]] || return 1
    [[ "$hash" =~ ^[0-9a-f]{64}$ ]] || return 1
    actual_size="$(stat -c '%s' "$backup_dir/$file" 2>/dev/null || true)"
    actual_hash="$(sha256sum "$backup_dir/$file" 2>/dev/null | awk '{print $1}')"
    [ "$actual_size" = "$size" ] || return 1
    [ "$actual_hash" = "$hash" ] || return 1
    if [ "$file" = "$db_name.$stamp" ]; then
      seen_main=true
      [ "$size" -gt 0 ] || return 1
    fi
    count=$((count + 1))
  done < <(tail -n +2 "$manifest")
  [ "$seen_main" = true ] && [ "$count" -ge 1 ]
}

move_quarantined_db_back() { # лучшее усилие после ошибки: оригиналы всё ещё лежат в карантине
  local data_dir="$1" live="$2" q base
  for q in "$live"/*; do
    [ -e "$q" ] || continue
    base="${q##*/}"
    mv -f "$q" "$data_dir/$base" 2>/dev/null || true
  done
}

restore_quarantined_db_after_partial_write() { # после начала замены сначала убираем новые части, затем возвращаем оригиналы
  local data_dir="$1" live="$2" backup_name="$3" suffix
  for suffix in "" "-wal" "-shm"; do
    rm -f "$data_dir/$backup_name$suffix"
  done
  move_quarantined_db_back "$data_dir" "$live"
}

restore_db_backup() { # restore_db_backup БАЗА ОТМЕТКА — проверка и постановка копии без удаления живой БД заранее
  local db_name="$1" stamp="$2" backup_dir="$DATA_DIR/backups" data_dir="$DATA_DIR" manifest stage live
  local file size hash extra suffix target i actual_size actual_hash name
  local files=() sizes=() hashes=()
  manifest="$backup_dir/$db_name.$stamp.complete"
  stage="$data_dir/.db-restore-new.$$"
  live="$data_dir/.db-restore-live.$$"
  rm -rf "$stage" "$live"
  mkdir -p "$stage" "$live" || return 1
  if ! verify_db_backup_manifest "$backup_dir" "$db_name" "$stamp"; then
    rm -rf "$stage" "$live"
    return 1
  fi

  while read -r file size hash extra; do
    [ -n "${file:-}" ] || continue
    files+=("$file")
    sizes+=("$size")
    hashes+=("$hash")
  done < <(tail -n +2 "$manifest")
  if [ "${#files[@]}" -eq 0 ]; then
    rm -rf "$stage" "$live"
    return 1
  fi

  # Все части копируются во временный каталог, сверяются с размером/SHA-256 из манифеста и побайтово
  # с резервной копией до того, как будет тронута хотя бы одна живая часть БД.
  for i in "${!files[@]}"; do
    file="${files[$i]}"
    if ! cp -a "$backup_dir/$file" "$stage/$file" || ! cmp -s "$backup_dir/$file" "$stage/$file"; then
      rm -rf "$stage" "$live"
      return 1
    fi
    actual_size="$(stat -c '%s' "$stage/$file" 2>/dev/null || true)"
    actual_hash="$(sha256sum "$stage/$file" 2>/dev/null | awk '{print $1}')"
    if [ "$actual_size" != "${sizes[$i]}" ] || [ "$actual_hash" != "${hashes[$i]}" ]; then
      rm -rf "$stage" "$live"
      return 1
    fi
  done

  # Живые файлы не удаляются, а перемещаются в карантин: даже сбой на середине замены не оставляет нас без БД.
  for name in velafall.db dementia.db demension.db; do
    for suffix in "" "-wal" "-shm"; do
      if [ -e "$data_dir/$name$suffix" ] || [ -L "$data_dir/$name$suffix" ]; then
        if ! mv "$data_dir/$name$suffix" "$live/$name$suffix"; then
          move_quarantined_db_back "$data_dir" "$live"
          rm -rf "$stage" "$live"
          return 1
        fi
      fi
    done
  done

  for i in "${!files[@]}"; do
    file="${files[$i]}"
    suffix=""
    if [ "$file" = "$db_name-wal.$stamp" ]; then suffix="-wal"; fi
    if [ "$file" = "$db_name-shm.$stamp" ]; then suffix="-shm"; fi
    target="$data_dir/$db_name$suffix"
    if ! mv "$stage/$file" "$target" || ! cmp -s "$backup_dir/$file" "$target"; then
      restore_quarantined_db_after_partial_write "$data_dir" "$live" "$db_name"
      rm -rf "$stage" "$live"
      return 1
    fi
    actual_size="$(stat -c '%s' "$target" 2>/dev/null || true)"
    actual_hash="$(sha256sum "$target" 2>/dev/null | awk '{print $1}')"
    if [ "$actual_size" != "${sizes[$i]}" ] || [ "$actual_hash" != "${hashes[$i]}" ]; then
      restore_quarantined_db_after_partial_write "$data_dir" "$live" "$db_name"
      rm -rf "$stage" "$live"
      return 1
    fi
  done

  rm -rf "$stage" "$live"
  return 0
}

OLD_REV="$(git_ rev-parse HEAD 2>/dev/null || true)"
if [ -z "$OLD_REV" ]; then
  write_status failed "Каталог панели не является клоном git: обновите панель командой установки из терминала"
  exit 1
fi

DB_PRESENT_BEFORE=false
for name in velafall.db dementia.db demension.db; do
  if [ -f "$DATA_DIR/$name" ]; then DB_PRESENT_BEFORE=true; fi
done

echo "--- Получение релиза $TARGET"
if ! git_ fetch --no-tags origin "+refs/tags/${TARGET}:refs/tags/${TARGET}" \
  || ! git_ show "refs/tags/${TARGET}:install.sh" > "$STATE_DIR/install.sh"; then
  ensure_running
  write_status failed "Не удалось скачать релиз $TARGET с GitHub. Панель работает на прежней версии"
  exit 1
fi

# Резервные копии БД, которые install.sh сделает в этом запуске, — с отметкой времени не раньше этой
START_STAMP="$(date +%Y%m%d-%H%M%S)"

echo "--- Установка $TARGET (install.sh)"
# VELAFALL_UPDATE_MANAGED=1 зеркалирует Windows-контракт: install.sh восстанавливает файлы, но не запускает службу —
# сначала updater возвращает прежний коммит и проверенную БД.
(cd "$INSTALL_DIR" && VELAFALL_UPDATE_MANAGED=1 PANEL_UPDATE_REF="$TARGET" bash "$STATE_DIR/install.sh")
RC=$?
rm -f "$STATE_DIR/install.sh"

if [ "$RC" = 0 ] && panel_up; then
  rm -rf "$RUNTIME_BACKUP_DIR"
  echo "=== Панель обновлена до $TARGET"
  write_status success "Панель обновлена до $TARGET"
  exit 0
fi
echo "=== install.sh завершился с кодом $RC"

NEW_REV="$(git_ rev-parse HEAD 2>/dev/null || true)"
if [ "$NEW_REV" = "$OLD_REV" ]; then
  # Код не менялся (не скачался релиз, локальные правки): прежняя версия цела, достаточно убедиться, что она запущена
  ensure_running
  write_status failed "Обновление не выполнено, код панели не менялся. Подробности в журнале"
  exit 1
fi

echo "--- Откат на прежнюю версию ($OLD_REV)"
write_status running "Обновление не удалось, откат на $FROM"
# Живую службу оставлять нельзя: она держит открытой БД, пока ниже подменяются код и файл БД
if ! systemctl stop "$(service_name)"; then
  ensure_running
  write_status failed "Не удалось остановить службу перед откатом. Обновите панель командой установки из терминала"
  exit 1
fi
for _ in $(seq 1 30); do
  systemctl is-active --quiet "$(service_name)" || break
  sleep 1
done
if systemctl is-active --quiet "$(service_name)"; then
  ensure_running
  write_status failed "Служба не остановилась за 30 секунд, откат отменён. Обновите панель командой установки из терминала"
  exit 1
fi
# reset --hard без проверки нельзя: при сбое (битый .git, блокировка) дальше восстановилась бы старая БД
# поверх НОВОГО кода — состояние хуже исходного
if ! git_ reset --hard "$OLD_REV"; then
  ensure_running
  write_status failed "Откат кода не удался (git reset). Обновите панель командой установки из терминала"
  exit 1
fi

# БД — из резервной копии этого обновления (install.sh копирует её после остановки службы): новая версия могла изменить схему.
# Файл БД до v0.1.4 назывался demension.db: копия восстанавливается под своим именем — его и ждёт возвращённая версия.
# Выбираются только наборы с полным манифестом и совпадающими SHA-256: основной файл без своего WAL — не резервная копия.
BACKUP=""
BACKUP_NAME=""
BACKUP_DIR="$DATA_DIR/backups"
for name in velafall.db dementia.db demension.db; do
  for f in "$BACKUP_DIR/$name".*; do
    [ -f "$f" ] || continue
    stamp="${f##*/$name.}"
    if [[ "$stamp" =~ ^[0-9]{8}-[0-9]{6}$ ]] && [[ ! "$stamp" < "$START_STAMP" ]] && [[ ! "$stamp" < "$BACKUP" ]] \
      && verify_db_backup_manifest "$BACKUP_DIR" "$name" "$stamp"; then
      BACKUP="$stamp"
      BACKUP_NAME="$name"
    fi
  done
done

DB_RESTORED=false
if [ "$DB_PRESENT_BEFORE" != true ]; then
  DB_RESTORED=true
elif [ -n "$BACKUP" ]; then
  if restore_db_backup "$BACKUP_NAME" "$BACKUP"; then
    DB_RESTORED=true
    echo "БД восстановлена из проверенной резервной копии $BACKUP_NAME.$BACKUP"
  else
    echo "Не удалось проверить или поставить резервную копию $BACKUP_NAME.$BACKUP; живая БД сохранена без замены"
  fi
else
  echo "Полная проверенная резервная копия БД этого обновления не найдена; живая БД сохранена без замены"
fi

ROLLBACK_BUILD_OK=false
if restore_runtime_backup; then
  echo "Прежние dist и production-зависимости восстановлены из снимка без обращения в сеть"
  ROLLBACK_BUILD_OK=true
else
  echo "Снимок прежней сборки недоступен — пересобираю прежнюю версию"
  if (cd "$INSTALL_DIR" && npm ci --prefix server && npm ci --prefix client && npm run build); then
    ROLLBACK_BUILD_OK=true
  fi
fi

ROLLBACK_OK=false
if [ "$ROLLBACK_BUILD_OK" = true ] && [ "$DB_RESTORED" = true ]; then
  systemctl restart "$(service_name)" || true
  if panel_up; then ROLLBACK_OK=true; fi
fi

if [ "$ROLLBACK_OK" = true ]; then
  rm -rf "$RUNTIME_BACKUP_DIR"
  echo "=== Откат выполнен: панель работает на $FROM"
  write_status rolled_back "Обновление до $TARGET не удалось, панель возвращена на $FROM. Подробности в журнале"
  exit 1
fi
ensure_running
echo "=== Откат не удался"
write_status failed "Обновление и откат не удались. Обновите панель командой установки из терминала"
exit 1
