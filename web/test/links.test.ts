import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STRINGS } from '../src/i18n.ts';

test('"Connect your AI" links to a heading that is in the instructions', () => {
  for (const { aiHowUrl } of [STRINGS.en.owner.set, STRINGS.zh.owner.set]) {
    const [, file, anchor] = /^https:\/\/github\.com\/bicheng-ai\/nopeek\/blob\/main\/([\w.-]+)#(.+)$/.exec(aiHowUrl)!;
    const headings = [...readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').matchAll(/^#+ (.+)$/gm)];
    // as GitHub makes an anchor of a heading
    const anchors = headings.map(([, h]) =>
      h!
        .toLowerCase()
        .replace(/[^\p{L}\p{N} -]/gu, '')
        .replaceAll(' ', '-'),
    );
    assert.ok(anchors.includes(decodeURIComponent(anchor!)), aiHowUrl);
  }
});
