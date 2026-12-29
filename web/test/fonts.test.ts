import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('the Chinese font has every Chinese character of the text', () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const ranges = [...read('../src/fonts/fonts.css').matchAll(/unicode-range:\s*([^;]+);/g)];
  assert.equal(ranges.length, 3);
  const used = new Set(
    (read('../src/i18n.ts') + read('../index.html') + read('../owner.html')).match(/[\u3000-\uffef]/g),
  );
  assert.ok(used.size > 100);
  // The wide face (the last) is for headings: the small print of the two bills, of the wallet and the last line are not in it.
  const headings = new Set(
    (read('../src/i18n.ts') + read('../index.html') + read('../owner.html'))
      .replace(/^  bills: \{\n(.*?\n)(.*?)^  \},$/gms, '$1')
      .replace(/^ +(legal|getPhone): .*$/gm, '')
      .match(/[\u3000-\uffef]/g),
  );
  for (const [i, [, range]] of ranges.entries()) {
    const has = new Set(range.split(/,\s*/).map((u) => String.fromCodePoint(parseInt(u.trim().slice(2), 16))));
    assert.deepEqual(
      [...(i === 2 ? headings : used)].filter((c) => !has.has(c)),
      [],
      'run: npm run fonts',
    );
  }
});
