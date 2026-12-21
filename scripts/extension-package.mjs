import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const store = join(root, 'data', 'vpn-extensions');
export const stateFile = join(store, 'state.json');
export const dependency = '@velafall/plugin-extensions';
export const read = path => JSON.parse(readFileSync(path, 'utf8'));
export const archivePath = pkg => join(store, pkg.commit + '.tgz');
export const state = () => existsSync(stateFile) ? read(stateFile) : {};
export const bundled = () => {
  const pkg = read(join(root, 'server', 'package-lock.json')).packages['node_modules/' + dependency];
  return validate({ abi: 1, version: pkg.version, integrity: pkg.integrity, commit: pkg.resolved.split('/').at(-1) });
};

export function validate(pkg) {
  const { abi, version, commit, integrity } = pkg;
  if (abi !== 1 || typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
      typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit) ||
      typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
    throw new Error('Проверьте версию ABI, номер выпуска, коммит и SHA-512 расширений');
  }
  return { abi, version, commit, integrity };
}

export function newer(pkg, base) {
  const prior = base.version.split('.').map(Number);
  for (const [i, value] of pkg.version.split('.').map(Number).entries()) {
    if (value !== prior[i]) return value > prior[i];
  }
  return false;
}

// Never downgrade a panel upgrade to a stale local extension or an earlier ABI.
export function selected(pin, base) {
  return pin?.abi === base.abi && newer(validate(pin), base) ? validate(pin) : base;
}

export function verify(pkg, data) {
  if ('sha512-' + createHash('sha512').update(data).digest('base64') !== pkg.integrity) {
    throw new Error('Не совпадает SHA-512 архива расширений');
  }
}

export function npm(cwd, args) {
  if (!process.env.npm_execpath) throw new Error('Запустите команду через npm run extensions');
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' });
}

// Let npm extract the verified tarball, without registry access or lifecycle scripts.
export function withPackage(pkg, workspace, use) {
  if (pkg.commit === bundled().commit) {
    return use(join(root, workspace, 'node_modules', dependency));
  }
  const bytes = readFileSync(archivePath(pkg));
  verify(pkg, bytes);
  const tmp = mkdtempSync(join(store, 'unpack-'));
  try {
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({
      private: true, dependencies: { [dependency]: 'file:extension.tgz' },
    }));
    writeFileSync(join(tmp, 'extension.tgz'), bytes);
    npm(tmp, ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save']);
    const dir = join(tmp, 'node_modules', dependency);
    const manifest = read(join(dir, 'package.json'));
    if (manifest.name !== dependency || manifest.version !== pkg.version) throw new Error('Неверная версия пакета расширений');
    return use(dir);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
