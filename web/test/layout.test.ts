import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/** The answer of a media query for a window of this size, as far as this site uses them. */
const matches = (query: string, width: number, height: number) =>
  query.split(',').some((part) =>
    [...part.matchAll(/(min|max)-(width|height|aspect-ratio): ([\d.]+)(?:\/(\d+))?/g)].every(([, side, what, a, b]) => {
      const size = what === 'width' ? width : what === 'height' ? height : width / height;
      const limit = Number(a) / Number(b ?? 1);
      return side === 'min' ? size >= limit : size <= limit;
    }),
  );

test('a window up to 567 wide, such as a laptop zoomed to 300%, is upright however low it is', () => {
  for (const file of [
    'index.html',
    'src/base.css',
    'src/bills/bills.css',
    'src/check/check.css',
    'src/eyes/eyes.css',
    'src/hero/hero.css',
    'src/hero/index.ts',
    'src/owner/owner.css',
    'owner.html',
    'src/rest/rest.css',
  ]) {
    const queries = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').match(/\([^'"{]*17\/20[^'"{]*/g);
    assert.ok(queries, file);
    for (const query of queries) {
      for (const width of [320, 360, 427, 480, 512, 567])
        assert.equal(matches(query, width, 256), matches(query, width, 640), `${file}, ${width} wide: ${query}`);
      // zoom gives widths such as 567.5: they belong to one of the two layouts as well
      assert.equal(matches(query, 567.5, 256), matches(query, 580, 256), `${file}, 567.5 wide: ${query}`);
    }
  }
});
