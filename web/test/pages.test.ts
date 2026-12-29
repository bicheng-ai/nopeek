// What both pages say about themselves: the card that is shown for a link, and the line at the end.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STRINGS } from '../src/i18n.ts';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SITE = 'https://bicheng-ai.github.io/nopeek/';
const pages = [
  { html: read('index.html'), url: SITE, words: STRINGS.en },
  { html: read('owner.html'), url: `${SITE}owner.html`, words: STRINGS.en.owner },
];

test('a link to a page shows its own title, text and picture', () => {
  for (const { html, url, words } of pages) {
    const metas = [...html.matchAll(/<meta\s+(?:property|name)="((?:og|twitter):[\w:]+)"\s+content="([^"]*)"/g)];
    const { 'og:image:alt': alt, ...tags } = Object.fromEntries(metas.map(([, name, content]) => [name, content]));
    assert.deepEqual(tags, {
      'og:type': 'website',
      'og:url': url,
      'og:title': words.title,
      'og:description': words.desc,
      'og:image': `${SITE}og.png`,
      'twitter:card': 'summary_large_image',
    });
    assert.ok(alt);
  }
});

test('the first screen names the chain and the encryption, and both pages end with whose project this is not', () => {
  for (const { hero, legal } of [STRINGS.en, STRINGS.zh]) {
    assert.match(hero.note, /BNB.*Zama FHE/);
    assert.match(legal, /Zama/);
  }
  assert.equal(STRINGS.en.legal, 'Not audited, endorsed or operated by Zama. Use at your own risk.');
  for (const { html } of pages) assert.match(html, /<footer[^>]*data-t="legal"/);
});
