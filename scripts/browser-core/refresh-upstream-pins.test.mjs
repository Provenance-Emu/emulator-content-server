import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveUrl, candidateDates, listedMembers } from './audit-libretro-archive.mjs';
import { pinsSource, refreshedPair } from './refresh-upstream-pins.mjs';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const pin = {
  module: 'demo_libretro.wasm',
  license: 'MIT',
  firmware: [{ path: 'demo.rom', optional: true }],
};
const record = () => ({
  core: 'demo',
  artifacts: {
    js: { status: 'downloaded', bytes: 10, sha256: a },
    wasm: { status: 'downloaded', bytes: 20, sha256: b },
  },
  info: { fields: { license: 'MIT', firmware0_path: 'demo.rom', firmware0_opt: 'true' } },
});
const smoke = () => ({
  core: 'demo',
  ok: true,
  origin: 'null',
  productionSandbox: true,
  pageErrors: [],
  unexpectedRequests: [],
});
const archive = {
  date: '2026-12-18',
  url: 'https://buildbot.libretro.com/nightly/emscripten/2026-12-18_RetroArch.7z',
  sizeBytes: 1000,
  sha256: a,
};
const pairs = {
  'demo_libretro.wasm': [
    [10, a],
    [20, b],
  ],
};

test('a core is pinned only when it started and its licence and required files are unchanged', () => {
  assert.deepEqual(refreshedPair(pin, record(), smoke()), pairs['demo_libretro.wasm']);
  assert.throws(() => refreshedPair(pin, record(), { ...smoke(), ok: false }), /Did not start/);
  assert.throws(
    () => refreshedPair(pin, record(), { ...smoke(), unexpectedRequests: ['https://x'] }),
    /Did not start/,
  );
  const relicensed = record();
  relicensed.info.fields.license = 'Non-commercial';
  assert.throws(() => refreshedPair(pin, relicensed, smoke()), /Licence changed/);
  // The same licence under its SPDX name, and a new optional file, are not changes to review.
  const renamed = record();
  renamed.info.fields.license = 'MIT-0';
  renamed.info.fields.firmware1_path = 'extra.rom';
  renamed.info.fields.firmware1_opt = 'true';
  assert.ok(refreshedPair(pin, renamed, smoke()));
  const narrowed = { ...record(), core: 'nestopia' };
  narrowed.info.fields.license = 'GPL-2.0-only';
  assert.throws(
    () =>
      refreshedPair({ ...pin, module: 'nestopia_libretro.wasm', license: 'GPLv2' }, narrowed, {
        ...smoke(),
        core: 'nestopia',
      }),
    /read as "or later"/,
  );
  const required = record();
  required.info.fields.firmware0_opt = 'false';
  assert.throws(() => refreshedPair(pin, required, smoke()), /Required files changed/);
  // A hand-reviewed list of required files stands in for the core's own.
  assert.ok(refreshedPair({ ...pin, firmwareReviewed: true }, required, smoke()));
  const oversized = record();
  oversized.artifacts.js.bytes = 8 * 1024 * 1024 + 1;
  assert.throws(() => refreshedPair(pin, oversized, smoke()), /oversized/);
  const partial = record();
  delete partial.artifacts.wasm;
  assert.throws(() => refreshedPair(pin, partial, smoke()), /Missing/);
});

test('the pin file names its archive and lists only pinned files as mirrored', () => {
  const unmirrored = pinsSource({ archive, pairs, mirror: { tag: null, sha256: [] } });
  assert.match(unmirrored, /date: '2026-12-18'/);
  assert.match(unmirrored, /base: '',\n {2}sha256: \[\],/);
  const mirrored = pinsSource({
    archive,
    pairs,
    mirror: { tag: 'browser-core-mirror-2026.12.18.1', sha256: [a, b] },
  });
  assert.match(mirrored, /releases\/download\/browser-core-mirror-2026\.12\.18\.1',/);
  assert.throws(
    () => pinsSource({ archive, pairs, mirror: { tag: null, sha256: [a] } }),
    /no release/,
  );
  assert.throws(
    () =>
      pinsSource({
        archive,
        pairs,
        mirror: { tag: 'browser-core-mirror-2026.12.18.1', sha256: ['c'.repeat(64)] },
      }),
    /not pinned/,
  );
  assert.throws(
    () => pinsSource({ archive, pairs, mirror: { tag: 'v1/../x', sha256: [] } }),
    /tag is invalid/,
  );
  assert.throws(
    () =>
      pinsSource({
        archive: { ...archive, url: 'https://example.test/2026-12-18_RetroArch.7z' },
        pairs,
        mirror: { tag: null, sha256: [] },
      }),
    /does not match its date/,
  );
});

test('the newest archive is looked for across the days libretro keeps one', () => {
  const dates = candidateDates(new Date('2027-01-03T05:00:00Z'));
  assert.equal(dates.length, 9);
  assert.equal(dates[0], '2027-01-03');
  assert.equal(dates[8], '2026-12-26');
  assert.equal(
    archiveUrl('2026-12-18'),
    'https://buildbot.libretro.com/nightly/emscripten/2026-12-18_RetroArch.7z',
  );
  assert.throws(() => archiveUrl('../x'), /YYYY-MM-DD/);
});

test('an archive listing must hold each wanted file once, as a plain file', () => {
  const member = (path, extra = '') => `Path = ${path}\nSize = 12\nAttributes = A\n${extra}`;
  const listing = [member('retroarch/demo_libretro.js'), member('retroarch/other.js')].join('\n\n');
  assert.deepEqual(
    [...listedMembers(listing, ['retroarch/demo_libretro.js'])],
    [['retroarch/demo_libretro.js', 12]],
  );
  assert.throws(() => listedMembers(listing, ['retroarch/absent.js']), /missing/);
  assert.throws(
    () => listedMembers(`${listing}\n\n${listing}`, ['retroarch/demo_libretro.js']),
    /not one plain file/,
  );
  assert.throws(
    () =>
      listedMembers(member('retroarch/demo_libretro.js', 'Symbolic Link = /etc/passwd\n'), [
        'retroarch/demo_libretro.js',
      ]),
    /not one plain file/,
  );
});
