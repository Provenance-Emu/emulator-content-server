import assert from 'node:assert/strict';
import test from 'node:test';
import {
  catalogResults,
  loadCatalog,
  parseCatalog,
  thumbnailUrl,
} from '../src/player/skins/catalog.js';
import { boundedFetch } from '../src/player/skins/network.js';

const entry = (i: number) => ({
  id: 'id' + i,
  name: 'Pebble ' + i,
  systems: ['NES'],
  downloadURL: 'https://deltastyles.com/files/' + i + '.deltaskin',
  thumbnailURL:
    'https://github.com/Provenance-Emu/skins/releases/download/thumbnails/7335d72cce544432.png',
});
test('catalog skips malformed records, normalizes systems and shows fifty before loading thumbnails', () => {
  const c = parseCatalog(
    JSON.stringify({
      version: 2,
      skins: [...Array.from({ length: 53 }, (_, i) => entry(i)), { name: 'bad' }, null],
    }),
  );
  assert.equal(c.entries.length, 53);
  assert.equal(c.dropped, 2);
  assert.equal(c.entries[0]?.systems[0], 'nes');
  assert.equal(catalogResults(c, '', 'nes').items.length, 50);
  assert.equal(catalogResults(c, '', 'nes', 100).items.length, 53);
  assert.equal(catalogResults(c, '', 'nes', 100).total, 53);
  assert.equal(catalogResults(c, 'Pebble 12', 'nes').total, 1);
  assert.equal(
    thumbnailUrl(c.entries[0]!),
    'https://raw.githubusercontent.com/Provenance-Emu/skins/main/thumbnails/7335d72cce544432.png',
  );
  assert.throws(() => parseCatalog('{}'));
  assert.equal(parseCatalog('{"skins":[]}').entries.length, 0);
});
test('network omits credentials/referrer, rejects destinations, redirects and oversized streams', async () => {
  let init: RequestInit | undefined;
  const fetcher: typeof fetch = async (_u, i) => {
    init = i;
    return new Response('abc');
  };
  assert.equal(
    new TextDecoder().decode(
      await boundedFetch('https://emuskins.com/catalog.json', 10, undefined, fetcher),
    ),
    'abc',
  );
  assert.equal(init?.credentials, 'omit');
  assert.equal(init?.referrerPolicy, 'no-referrer');
  assert.equal(init?.redirect, 'error');
  for (const u of [
    'http://emuskins.com/catalog.json',
    'https://emuskins.com.evil.test/catalog.json',
    'https://user@emuskins.com/catalog.json',
    'https://localhost/a',
  ])
    await assert.rejects(boundedFetch(u, 10, undefined, fetcher));
  await assert.rejects(
    boundedFetch('https://emuskins.com/catalog.json', 2, undefined, fetcher),
    /limit/,
  );
});
test('offline catalog returns stale cache and fresh cache avoids networking', async () => {
  let cache = { text: JSON.stringify({ skins: [entry(1)] }), time: 0 };
  const storage = {
    getCatalog: async () => cache,
    putCatalog: async (v: typeof cache) => {
      cache = v;
    },
  };
  let calls = 0;
  const offline: typeof fetch = async () => {
    calls++;
    throw Error('Offline');
  };
  const c = await loadCatalog(storage, false, undefined, offline, 100_000_000);
  assert.equal(c.stale, true);
  assert.equal(c.catalog.entries.length, 1);
  cache.time = 100_000_000;
  await loadCatalog(storage, false, undefined, offline, 100_000_001);
  assert.equal(calls, 2);
});

test('current-size catalogs include Manic skins for Jaguar CD even without search text', () => {
  const skin = {
    ...entry(0),
    name: 'Paw',
    systems: ['jaguar'],
    downloadURL: 'https://deltastyles.com/files/skins/648/jp-keypad.manicskin',
    thumbnailURL: entry(0).thumbnailURL.replace('thumbnails/', 'thumbnails-10/'),
  };
  const c = parseCatalog(
    JSON.stringify({ skins: [skin, ...Array.from({ length: 9500 }, (_, i) => entry(i + 1))] }),
  );
  const result = catalogResults(c, '', 'com.provenance.jaguarcd');
  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.format, 'manic');
  assert.ok(thumbnailUrl(result.items[0]!));
  assert.equal(catalogResults(c, 'Jaguar Paw', '').total, 1);
  assert.equal(catalogResults(c, 'missing', 'jaguar').total, 0);
});
