import {
  cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archivePath, bundled, newer, npm, read, root, selected, state, stateFile, store, validate, verify, withPackage } from './extension-package.mjs';
import { prepare } from './prepare-extensions.mjs';

const stage = join(store, 'staging');
const workspaces = ['server', 'client'];
const targets = ['server/src/extensions', 'client/src/extensions',
  'server/src/scripts/update-awg.sh', 'server/src/scripts/deploy-bridge.sh', 'server/dist', 'client/dist'];
const label = pkg => pkg.version + ' (' + pkg.commit + ')';

async function download(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000), redirect: 'error' });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status);
  const chunks = [];
  for await (const chunk of response.body) {
    limit -= chunk.byteLength;
    if (limit < 0) throw new Error('Превышен размер файла расширений');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function latest() {
  const json = await download('https://raw.githubusercontent.com/ghostoftheeleven/velafall-plugins/main/extensions.json', 16384);
  return validate(JSON.parse(json.toString('utf8')));
}

async function cache(pkg) {
  const archive = await download('https://codeload.github.com/ghostoftheeleven/velafall-plugins/tar.gz/' + pkg.commit, 32 << 20);
  verify(pkg, archive);
  const tmp = join(stage, 'package.tgz');
  writeFileSync(tmp, archive);
  renameSync(tmp, archivePath(pkg));
}

function build(pkg) {
  for (const workspace of workspaces) {
    const source = join(root, workspace);
    const dest = join(stage, workspace);
    mkdirSync(dest);
    // Never copy data, .env, Git metadata or previous build artifacts into the build.
    const files = ['package.json', 'tsconfig.json', 'src'];
    if (workspace === 'client') files.push('public', 'index.html', 'tsconfig.app.json',
      'tsconfig.node.json', 'vite.config.ts', 'postcss.config.js');
    for (const file of files) cpSync(join(source, file), join(dest, file), { recursive: true });
    symlinkSync(join(source, 'node_modules'), join(dest, 'node_modules'), 'junction');
    withPackage(pkg, workspace, dir => prepare(dest, workspace, dir, pkg.commit));
    npm(dest, ['run', 'build']);
    for (const output of workspace === 'client' ? ['index.html'] :
      ['index.js', 'extensions/workers.js', 'scripts/update-awg.sh', 'scripts/deploy-bridge.sh']) {
      if (!statSync(join(dest, 'dist', output)).size) throw new Error('Пустой файл сборки ' + output);
    }
  }
}

// All target paths are fixed. The state file is the last commit marker.
// Recovery is idempotent even if the process died between two renames.
export function restore(project, dir) {
  for (const path of [...targets].reverse()) {
    const old = join(dir, 'old', path);
    if (!existsSync(old)) continue;
    rmSync(join(project, path), { recursive: true, force: true });
    renameSync(old, join(project, path));
  }
}

export function swap(project, dir, pin, next) {
  const pending = join(dir, 'next.json');
  writeFileSync(pending, JSON.stringify(next));
  for (const path of targets) {
    const old = join(dir, 'old', path);
    mkdirSync(dirname(old), { recursive: true });
    renameSync(join(project, path), old);
    renameSync(join(dir, path), join(project, path));
  }
  renameSync(pending, pin);
}

function finish(id) {
  if (state().id !== id) restore(root, stage);
  rmSync(stage, { recursive: true, force: true });
}

function recover() {
  if (!existsSync(stage)) return;
  const lock = join(stage, 'lock.json');
  if (existsSync(lock)) {
    const { pid, id } = read(lock);
    try { process.kill(pid, 0); } catch (e) {
      if (e.code !== 'ESRCH') throw e;
      finish(id);
      return;
    }
    throw new Error('Обновление ещё выполняется, PID ' + pid);
  }
  // An interruption before the lock was written leaves an empty directory.
  if (existsSync(join(stage, 'old'))) throw new Error('Отсутствует журнал транзакции');
  rmSync(stage, { recursive: true });
}

async function main(command) {
  if (command === 'recover') return recover();
  if (existsSync(stage)) throw new Error('Обновление занято или прервано. Проверьте npm run extensions -- recover');
  const base = bundled();
  const pin = state();
  const current = selected(pin.current, base);
  console.log('Выбрано для сборки', label(current));
  console.log('В составе панели', label(base));
  if (command === 'status') return;
  if (command === 'check') {
    console.log('Официальная версия', label(await latest()));
    return;
  }
  if (!['update', 'rollback', 'builtin'].includes(command)) {
    throw new Error('npm run extensions -- status|check|update|rollback|builtin|recover');
  }
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  mkdirSync(stage);
  writeFileSync(join(stage, 'lock.json'), JSON.stringify({ id, pid: process.pid }));
  try {
    let candidate = base;
    if (command === 'update') {
      candidate = await latest();
      if (!newer(candidate, current)) return console.log('Новой версии нет');
      await cache(candidate);
    }
    if (command === 'rollback') {
      if (!pin.previous || current.commit !== pin.current.commit) throw new Error('Нет предыдущей версии');
      candidate = selected(pin.previous, base);
    }
    if (candidate.commit === current.commit) return console.log('Версия уже выбрана');
    build(candidate);
    swap(root, stage, stateFile, { id, current: candidate, previous: current });
    console.log('Сборка готова', label(candidate), 'Запустите службу панели.');
  } finally {
    finish(id);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
