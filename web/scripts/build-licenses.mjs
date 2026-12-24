// Writes public/licenses.txt: the licence of every package that can end up in the built site. Run: npm run licenses
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const { packages } = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'));
const parts = Object.entries(packages)
  .filter(([path, p]) => path && !p.dev && !p.devOptional)
  .map(([path, p]) => {
    const folder = new URL(`${path}/`, root);
    const file = readdirSync(folder).find((f) => /^licen[cs]e/i.test(f));
    if (!file) throw new Error(`No licence file in ${path}`);
    const name = path.replace(/^.*node_modules\//, '');
    return `== ${name} ${p.version} (${p.license}) ==\n${readFileSync(new URL(file, folder), 'utf8').trim()}\n`;
  });
parts.push(
  `== Glow Sans SC 0.93 (OFL-1.1), cut down to the characters in use ==\n${readFileSync(new URL('src/fonts/OFL.txt', root), 'utf8').trim()}\n`,
);
writeFileSync(new URL('public/licenses.txt', root), parts.join('\n\n').replaceAll('\r\n', '\n'));
console.log(`public/licenses.txt: ${parts.length} parts`);
