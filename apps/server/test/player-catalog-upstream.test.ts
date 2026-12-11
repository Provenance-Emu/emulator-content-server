import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseManifest } from '@ecs/plugins';
import { PROVENANCE_SYSTEMS } from '@ecs/protocol';
import { playerCatalog } from '../src/player-catalog.js';
import { addedCorePins } from '../src/player-catalog-added.js';
import { pinnedArchive, pinnedPairs } from '../src/player-catalog-pins.js';
import { upstreamCorePins } from '../src/player-catalog-upstream-data.js';

test('PCSX ReARMed defaults to one matched official pair while retaining existing media/runtime limits', () => {
  const entries = playerCatalog.filter((entry) => entry.id === 'org.libretro.pcsx-rearmed');
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.ok(entry?.upstream);
  assert.equal(entry.url, null);
  assert.equal(entry.sha256, null);
  assert.equal(entry.available, true);
  const web = entry.upstream.manifest.player?.web;
  assert.ok(web);
  assert.equal(web.runtime, 'retroarch-emscripten-esm');
  assert.equal(web.threaded, false);
  assert.equal(web.saveCompletion, 'none');
  assert.equal(web.maxContentBytes, 512 * 1024 * 1024);
  assert.deepEqual(web.contentExtensions, ['exe', 'chd', 'pbp', 'iso']);
  assert.equal(web.buildVersion, `web.libretro.com ${pinnedArchive.date}`);
  assert.deepEqual(
    entry.upstream.resources.map((resource) => resource.url),
    [
      'https://web.libretro.com/pcsx_rearmed_libretro.js',
      'https://web.libretro.com/pcsx_rearmed_libretro.wasm',
    ],
  );
  const [loader, wasm] = pinnedPairs['pcsx_rearmed_libretro.wasm'] ?? [];
  assert.ok(loader && wasm);
  assert.equal(web.loader.sha256, loader[1]);
  assert.equal(web.wasm.sha256, wasm[1]);
  assert.match(entry.provenance?.sourceInfo ?? '', /43c6483ae90d5c5a9a6073465ec0902515a6ef8a/);
  assert.ok(entry.provenance?.license);
});

test('new source-built systems have one installable immutable package each', () => {
  for (const [id, system] of [
    ['pokemini', 'pokemonmini'],
    ['potator', 'supervision'],
    ['sameduck', 'megaduck'],
    ['mednafen-pcfx', 'pcfx'],
  ]) {
    const entries = playerCatalog.filter((entry) => entry.id === `org.libretro.${id}`);
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry?.available, true);
    assert.deepEqual(entry.systems, [`com.provenance.${system}`]);
    assert.equal(
      entry.url,
      `https://github.com/Provenance-Emu/emulator-content-server/releases/download/browser-core-notices-${id === 'atari800' || id === 'potator' ? '2026.11.07.1' : '2026.11.06.1'}/${id}.ecsplayer`,
    );
    assert.match(entry.sha256 ?? '', /^[a-f0-9]{64}$/);
    assert.ok((entry.downloadBytes ?? 0) > 0);
  }
});

test('source-built Atari and Intellivision cores are installable from immutable central releases', () => {
  for (const [id, system] of [
    ['stella2014', '2600'],
    ['freeintv', 'intellivision'],
    ['atari800', '5200'],
  ]) {
    const matches = playerCatalog.filter((entry) => entry.id === `org.libretro.${id}`);
    assert.equal(matches.length, 1);
    const [entry] = matches;
    assert.equal(entry?.available, true);
    assert.deepEqual(entry.systems, [`com.provenance.${system}`]);
    assert.equal(
      entry.url,
      `https://github.com/Provenance-Emu/emulator-content-server/releases/download/browser-core-notices-${id === 'atari800' || id === 'potator' ? '2026.11.07.1' : '2026.11.06.1'}/${id}.ecsplayer`,
    );
    assert.match(entry.sha256 ?? '', /^[a-f0-9]{64}$/);
    assert.ok((entry.downloadBytes ?? 0) > 0);
  }
});

test('Jaguar catalog pins the 3.10.0 HLE package with Jaguar CD support', () => {
  const jaguar = playerCatalog.find((entry) => entry.id === 'org.libretro.virtualjaguar');
  assert.ok(jaguar);
  assert.equal(jaguar.name, 'Virtual Jaguar 3.10.0');
  assert.deepEqual(jaguar.systems, ['com.provenance.jaguar', 'com.provenance.jaguarcd']);
  assert.match(jaguar.description, /profile 1\.2\.0/);
  assert.match(jaguar.description, /CDI\/CHD/);
  assert.match(jaguar.description, /CUE\/BIN/);
  assert.equal(jaguar.available, true);
  assert.equal(
    jaguar.url,
    'https://github.com/Provenance-Emu/emulator-content-server/releases/download/browser-core-notices-2026.11.06.1/virtualjaguar.ecsplayer',
  );
  const receipt = JSON.parse(
    readFileSync(
      new URL(
        '../../../../docs/operations/published-notice-reissue-2026-11-06.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const profile = receipt.profiles.find((p: { id: string }) => p.id === jaguar.id);
  assert.ok(profile);
  assert.equal(jaguar.sha256, profile.package.sha256);
  assert.equal(jaguar.downloadBytes, profile.package.sizeBytes);
  assert.equal(
    profile.originalPackage.sha256,
    'b3c8dbd57a7691a2e7335e99f9c2afe120be5a2d229a6f3c0b1994e654e016de',
  );
});

test('upstream player catalog entries have valid pinned web-player manifests', () => {
  const entries = playerCatalog.filter((entry) => entry.upstream);
  assert.equal(entries.length, 79);
  for (const id of ['org.libretro.ecwolf', 'org.libretro.tyrquake', 'org.libretro.vitaquake2']) {
    const entry = entries.find((e) => e.id === id);
    assert.ok(entry);
    assert.equal(entry.available, false);
    assert.ok(entry.reason);
  }
  assert.ok(entries.some((entry) => entry.id === 'org.libretro.pcsx-rearmed'));
  const prboom = entries.find((entry) => entry.id === 'org.libretro.prboom');
  assert.equal(prboom?.available, true);
  assert.deepEqual(prboom?.upstream?.manifest.player?.web?.contentExtensions, ['wad', 'iwad']);
  assert.deepEqual(prboom?.provenance?.firmware, [{ path: 'prboom.wad', optional: false }]);
  for (const id of [
    'org.libretro.gearboy',
    'org.libretro.mgba',
    'org.libretro.vba-next',
    'org.libretro.gearsystem',
    'org.libretro.snes9x',
    'org.libretro.picodrive',
    'org.libretro.mame2003-plus',
    'org.libretro.fbneo',
    'org.libretro.vice-x64sc',
    'org.libretro.doublecherrygb',
    'org.libretro.genesis-plus-gx-wide',
    'org.libretro.gearcoleco',
    'org.libretro.handy',
    'org.libretro.gme',
    'org.libretro.minivmac',
    'org.libretro.mu',
    'org.libretro.neocd',
    'org.libretro.o2em',
    'org.libretro.opera',
    'org.libretro.vecx',
    'org.libretro.vice-x64',
    'org.libretro.vice-xscpu64',
    'org.libretro.fbalpha2012',
  ])
    assert.ok(
      entries.some((entry) => entry.id === id),
      `missing ${id}`,
    );
  const advertisedSystems = entries.flatMap((entry) => entry.systems);
  for (const system of [
    'fds',
    'segacd',
    'pcecd',
    '3DO',
    'colecovision',
    'odyssey2',
    'palmos',
    'macintosh',
    'music',
  ])
    assert.ok(advertisedSystems.includes(`com.provenance.${system}`));
  for (const entry of entries) {
    const { upstream } = entry;
    assert.ok(upstream);
    const manifest = parseManifest(upstream.manifest);
    assert.equal(manifest.id, entry.id);
    assert.equal(manifest.kind, 'player');
    assert.deepEqual(manifest.player?.systems, entry.systems);
    assert.equal(manifest.player?.web?.runtime, 'retroarch-emscripten-esm');
    assert.equal(manifest.player?.web?.threaded, false);
    assert.equal(manifest.player?.web?.saveCompletion, 'none');
    assert.ok(
      manifest.player?.web?.contentExtensions.every(
        (extension) => !['cue', 'gdi', 'ccd', 'm3u'].includes(extension),
      ),
    );
    assert.equal(upstream.resources.length, 2);
    assert.equal(
      entry.downloadBytes,
      upstream.resources.reduce((sum, r) => sum + r.sizeBytes, 0),
    );
    for (const resource of upstream.resources) {
      assert.match(
        resource.url,
        /^https:\/\/web\.libretro\.com\/[A-Za-z0-9_]+_libretro\.(?:js|wasm)$/,
      );
      assert.match(resource.sha256, /^[a-f0-9]{64}$/);
      assert.ok(resource.sizeBytes > 0);
    }
  }
});

test('requested Provenance systems have a player or an explicit installation blocker', () => {
  for (const system of [
    '2600',
    '5200',
    '7800',
    'intellivision',
    'gb',
    'gbc',
    'gba',
    'nes',
    'snes',
    'gamegear',
    'vb',
    'jaguar',
    'jaguarcd',
    'dreamcast',
    'naomi',
    'naomi2',
    'atomiswave',
    'gamecube',
    'wii',
  ]) {
    const entries = playerCatalog.filter((entry) =>
      entry.systems.includes(`com.provenance.${system}`),
    );
    assert.ok(entries.length, `missing player status for ${system}`);
    for (const entry of entries) {
      if (!entry.available) assert.ok(entry.reason, `${entry.id} needs an installation blocker`);
    }
  }
  for (const id of ['org.dolphin.wasm', 'org.flycast.wasm-jit']) {
    const entry = playerCatalog.find((candidate) => candidate.id === id);
    assert.ok(entry);
    assert.equal(entry.available, false);
    assert.equal(entry.url, null);
    assert.equal(entry.sha256, null);
    assert.equal(entry.upstream, undefined);
  }
});

test('catalog refresh retains byte caps, immutable metadata provenance and explicit startup-only limits', () => {
  assert.equal(new Set(upstreamCorePins.map((pin) => pin.id)).size, upstreamCorePins.length);
  for (const pin of [...upstreamCorePins, ...addedCorePins]) {
    assert.ok(pin.loaderBytes <= 8 * 1024 * 1024);
    assert.ok(pin.wasmBytes <= 64 * 1024 * 1024);
    assert.match(
      pin.sourceInfo,
      /^https:\/\/raw\.githubusercontent\.com\/libretro\/libretro-super\/[a-f0-9]{40}\/dist\/info\/[A-Za-z0-9_]+_libretro\.info$/,
    );
    assert.match(pin.infoSha256, /^[a-f0-9]{64}$/);
    assert.ok(pin.license);
    const entry = playerCatalog.find((entry) => entry.id === pin.id);
    assert.equal(
      entry?.upstream?.manifest.player?.web?.buildVersion,
      `web.libretro.com ${pinnedArchive.date}`,
    );
    assert.match(entry?.description ?? '', /Experimental.*startup verified.*unverified/);
    assert.equal(entry?.upstream?.manifest.player?.web?.saveCompletion, 'none');
  }
  for (const [id, firmware] of [
    ['gearcoleco', 'colecovision.rom'],
    ['opera', 'panafz1.bin'],
    ['o2em', 'o2rom.bin'],
    ['mu', 'palmos41-en-m515.rom'],
    ['minivmac', 'MacII.ROM'],
  ]) {
    const entry = playerCatalog.find((entry) => entry.id === `org.libretro.${id}`);
    assert.ok(entry?.available);
    assert.ok(entry.description.includes(firmware ?? ''));
  }
  const vecx = playerCatalog.find((entry) => entry.id === 'org.libretro.vecx');
  assert.equal(vecx?.available, true);
  assert.deepEqual(vecx?.upstream?.manifest.player?.web?.defaultCoreOptions, {
    vecx_use_hw: 'Software',
  });
  for (const system of ['segacd', 'pcecd'])
    for (const entry of playerCatalog.filter(
      (entry) => entry.upstream && entry.systems.includes(`com.provenance.${system}`),
    )) {
      assert.ok(entry.upstream?.manifest.player?.web?.contentExtensions.includes('chd'));
      assert.match(entry.description, /requires.*BIOS|requires.*syscard3\.pce/i);
      assert.ok(!entry.upstream?.manifest.player?.web?.contentExtensions.includes('cue'));
    }
});

test('NeoCD stages basename uploads in the declared system subdirectory', () => {
  const entry = playerCatalog.find((entry) => entry.id === 'org.libretro.neocd');
  assert.equal(entry?.available, true);
  assert.equal(entry?.upstream?.manifest.player?.web?.systemFilesDirectory, 'neocd');
  assert.deepEqual(entry?.upstream?.manifest.player?.web?.contentExtensions, ['chd']);
});

test('source-built ProSystem installs use the pinned notice-bearing buildbot release', () => {
  const entry = playerCatalog.find((core) => core.id === 'org.libretro.prosystem');
  assert.ok(entry);
  const receipt = JSON.parse(
    readFileSync(
      new URL(
        '../../../../docs/operations/published-notice-reissue-2026-11-06.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const profile = receipt.profiles.find((p: { id: string }) => p.id === entry.id);
  assert.ok(profile);
  assert.match(entry.url ?? '', /browser-core-notices-2026\.11\.06\.1\/prosystem\.ecsplayer$/);
  assert.equal(entry.downloadBytes, profile.package.sizeBytes);
  assert.equal(entry.sha256, profile.package.sha256);
  assert.equal(
    profile.originalPackage.sha256,
    'd27dd1248abcda1598418b633f3e71f68fb11dcfb29757e7fb2eec48d0755d55',
  );
});

test('cores added from the 2026-12-11 nightly each play a known system and say what they need', () => {
  const known = new Set(PROVENANCE_SYSTEMS.map((system) => system.identifier));
  assert.equal(addedCorePins.length, 29);
  for (const pin of addedCorePins) {
    const entry = playerCatalog.find((candidate) => candidate.id === pin.id);
    assert.ok(entry?.available, pin.id);
    assert.ok(pin.systems.length === 1 && known.has(pin.systems[0] ?? ''), pin.id);
    assert.deepEqual(entry.provenance?.artifacts, []);
    for (const firmware of pin.firmware.filter((file) => !file.optional))
      assert.ok(entry.description.includes(firmware.path.split('/').at(-1) ?? ''), pin.id);
  }
  const quasi = playerCatalog.find((entry) => entry.id === 'org.libretro.quasi88');
  assert.equal(quasi?.upstream?.manifest.player?.web?.systemFilesDirectory, 'quasi88');
});
