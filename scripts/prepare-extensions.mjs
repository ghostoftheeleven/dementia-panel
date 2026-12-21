// Both workspaces compile the same immutable revision, including on Windows.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = process.argv[2];
if (!['client', 'server'].includes(workspace)) throw new Error('Expected client or server');
const root = fileURLToPath(new URL('../' + workspace + '/', import.meta.url));
const pkg = join(root, 'node_modules', '@velafall', 'plugin-extensions');
const generated = join(root, 'src', 'extensions');
const modules = new Map([
  ['vpn', 'shared/vpn'],
  ['amneziawg', 'plugins/amneziawg/panel'],
  ['vless-reality', 'plugins/vless-reality/panel'],
]);

function copySources(src, dest) {
  const entries = readdirSync(src, { withFileTypes: true });
  if (!entries.length) throw new Error('Empty extension directory ' + src);
  mkdirSync(dest, { recursive: true });
  for (const entry of entries) {
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copySources(from, to);
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) copyFileSync(from, to);
    else throw new Error('Unexpected extension source ' + from);
  }
}

rmSync(generated, { recursive: true, force: true });
for (const [name, path] of modules) {
  copySources(join(pkg, path, workspace), join(generated, name));
}
if (workspace === 'server') {
  for (const [name, script] of [['vpn', 'deploy-bridge.sh'], ['amneziawg', 'update-awg.sh']]) {
    const src = join(pkg, modules.get(name), 'scripts', script);
    if (!lstatSync(src).isFile()) throw new Error('Invalid extension script ' + src);
    const dest = join(root, 'src', 'scripts', script);
    rmSync(dest, { force: true });
    copyFileSync(src, dest);
  }
}
