import { randomUUID } from 'node:crypto';
import { shellQuote } from '../utils/net.js';

// An empty successful listing means absent. A failed Docker command never does.
function lookup(sudo: string, name: string, pluginId: string): string {
  return `set -f
name=${shellQuote(name)}
lookup() {
  row=$(${sudo}docker ps -a --no-trunc --filter "name=^/$name$" --format '{{.ID}} {{.State}} {{.Label "dementia.managed"}} {{.Label "dementia.plugin"}} {{.Label "dementia.operation"}}') || return 1
  set -- $row
  id=$1
  state=$2
  operation=$5
  [ -z "$row" ] || { [ "$3" = 1 ] && [ "$4" = ${shellQuote(pluginId)} ]; }
}`;
}

export function removeDockerService(sudo: string, name: string, pluginId: string, dir: string | null): string {
  return `${lookup(sudo, name, pluginId)}
lookup || exit 1
if [ -n "$id" ]; then ${sudo}docker rm -f "$id" || exit 1; fi
${dir ? `${sudo}rm -rf ${shellQuote(dir)}` : ''}`;
}

export function replaceDockerService(sudo: string, name: string, pluginId: string, args: string[], dir: string | null): string {
  const token = randomUUID();
  const run = [args[0], `--label dementia.operation=${token}`, ...args.slice(1)].join(' ');
  const script = dir ? `app=${shellQuote(dir + '/app.py')}
next="$app.${token}.new"
saved="$app.${token}.old"
${sudo}mkdir -p ${shellQuote(dir)} || exit 1
trap '${sudo}rm -f "$next"' EXIT
${sudo}tee "$next" >/dev/null && ${sudo}chmod 644 "$next" || exit 1` : '';
  return `${lookup(sudo, name, pluginId)}
${script}
lookup || exit 1
old=$id
before=$state
renamed=no
rollback() {
  ${dir ? `if ${sudo}test -f "$saved"; then
    ${sudo}mv -f "$saved" "$app" || return 1
  elif [ "$installed" = yes ]; then
    ${sudo}rm -f "$app" || return 1
  fi` : ''}
  if [ "$renamed" = yes ]; then
    ${sudo}docker rename "$old" "$name" >/dev/null || return 1
    if [ "$before" = running ]; then
      ${sudo}docker start "$old" >/dev/null || return 1
      lookup && [ "$id" = "$old" ] && [ "$state" = running ] || return 1
    fi
  fi
}
failed() {
  rollback || exit 42
  exit 1
}
if [ -n "$old" ]; then
  case "$before" in running|exited|created) ;; *) exit 1 ;; esac
  ${sudo}docker rename "$old" "$name-previous-${token}" >/dev/null || exit 1
  renamed=yes
  if [ "$before" = running ]; then ${sudo}docker stop "$old" >/dev/null || failed; fi
fi
${dir ? `installed=no
if ${sudo}test -f "$app"; then ${sudo}mv "$app" "$saved" || failed; fi
${sudo}mv "$next" "$app" || failed
installed=yes` : ''}
if ${sudo}${run} >/dev/null && lookup && [ "$operation" = ${token} ] && [ "$state" = running ]; then
  if [ -n "$old" ] && ! ${sudo}docker rm "$old" >/dev/null; then echo cleanup-pending; fi
  ${dir ? `${sudo}rm -f "$saved" || echo cleanup-pending` : ''}
  exit 0
fi
lookup || exit 42
if [ -n "$id" ]; then
  [ "$operation" = ${token} ] && ${sudo}docker rm -f "$id" >/dev/null || exit 42
fi
failed`;
}
