// Cuts Glow Sans SC down to the Chinese characters the website uses. Run again after a text change: npm run fonts -- <folder>
// <folder> holds the unpacked GlowSansSC-Normal and GlowSansSC-Extended zips from https://github.com/welai/glow-sans/releases/tag/v0.93
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import subset from 'subset-font';

const root = new URL('../', import.meta.url);
const text =
  ['src/i18n.ts', 'index.html', 'owner.html'].map((f) => readFileSync(new URL(f, root), 'utf8')).join('') +
  '年月日时分秒上午下'; // dates and times come from the browser
const chars = [...new Set(text)].filter((c) => c >= '\u3000' && c <= '\uffef').sort();
const range = chars.map((c) => `U+${c.codePointAt(0).toString(16)}`).join(', ');

const folder = process.argv[2];
const sources = readdirSync(folder, { recursive: true });
const faces = [
  ['Glow Sans SC', '100 599', 'GlowSansSC-Normal-Medium'],
  ['Glow Sans SC', '600 900', 'GlowSansSC-Normal-Bold'],
  ['Glow Sans SC Extended', '100 900', 'GlowSansSC-Extended-Heavy'],
];
const css = [];
const before = readFileSync(new URL('src/fonts/fonts.css', root), 'utf8').match(/@font-face \{[^}]*\}\n/g);
for (const [family, weight, file] of faces) {
  const source = sources.find((f) => f.endsWith(`${file}.otf`));
  if (!source) {
    // test/fonts.test.ts says whether the old cut still has every character it needs
    css.push(before.find((face) => face.includes(file)));
    console.warn(`${file}.otf is not in ${folder}: left as it is`);
    continue;
  }
  const font = await subset(readFileSync(join(folder, source)), chars.join(''), { targetFormat: 'woff2' });
  writeFileSync(new URL(`src/fonts/${file}.woff2`, root), font);
  css.push(`@font-face {
  font-family: '${family}';
  font-weight: ${weight};
  font-display: swap;
  src: url('./${file}.woff2') format('woff2');
  unicode-range: ${range};
}
`);
  console.log(`${file}: ${chars.length} characters, ${font.length} bytes`);
}
writeFileSync(new URL('src/fonts/fonts.css', root), `/* written by scripts/build-fonts.mjs */\n${css.join('')}`);
