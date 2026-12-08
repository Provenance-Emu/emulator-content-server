import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const page = await readFile(new URL('../../play/index.html', import.meta.url), 'utf8');

test('the player page draws edge to edge so its safe-area insets apply on a phone', () => {
  assert.match(page, /name="viewport" content="[^"]*viewport-fit=cover/);
});

test('the player page opens without browser bars from a home screen', () => {
  assert.match(page, /name="apple-mobile-web-app-capable" content="yes"/);
  // The page's content policy allows no inline script and no other origin.
  assert.doesNotMatch(page, /<script(?![^>]*src="\/src\/player\/main\.ts")/);
  assert.doesNotMatch(page, /https?:\/\//);
});
