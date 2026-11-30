import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
test('game is self-contained and provides a non-WebGL fallback', async () => {
  const html = await readFile(new URL('dice.html', root), 'utf8');
  assert.match(html, /id="scene-error"/);
  assert.match(html, /href="\.\/index\.html"/);
  assert.match(html, /src="\.\/assets\/dice\.bundle\.js"/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
});

test('throw controls and result are usable without a pointer', async () => {
  const html = await readFile(new URL('dice.html', root), 'utf8');
  for (const id of ['strength', 'direction']) assert.match(html, new RegExp(`for="${id}"`));
  assert.match(html, /<button[^>]*id="throw"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);
});
