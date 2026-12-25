import assert from 'node:assert/strict';
import test from 'node:test';
import type { WebPlayerDescriptor } from '@ecs/client';
import {
  assetPlayHref,
  playerReturnHref,
  sourcePlayHref,
  supportedPlayer,
} from '../src/player/links.js';
import { fixture } from './player-fixture.js';

test('Play links admit only supported NES content and currently local sources, with encoded IDs', () => {
  const f = fixture();
  const rom = f.manifest.files[0];
  const battery = f.manifest.files[1];
  assert.ok(rom);
  assert.ok(battery);
  assert.equal(assetPlayHref(f.core, f.item, rom), '/play/?item=item&asset=rom');
  assert.equal(assetPlayHref(null, f.item, rom), null);
  assert.equal(
    assetPlayHref(f.core, { ...f.item, systemIdentifier: 'com.provenance.snes' }, rom),
    null,
  );
  assert.equal(assetPlayHref(f.core, f.item, battery), null);
  assert.equal(
    assetPlayHref(f.core, f.item, { ...rom, relativePath: 'game.zip' }),
    '/play/?item=item&asset=rom',
  );
  assert.equal(sourcePlayHref(f.core, f.source), '/play/?source=source');
  for (const availability of ['evicted', 'offline', 'unknown'])
    assert.equal(sourcePlayHref(f.core, { ...f.source, availability }), null);
  assert.equal(sourcePlayHref(f.core, { ...f.source, systemId: null }), null);
  assert.equal(sourcePlayHref(f.core, { ...f.source, kind: 'battery_save' }), null);
  assert.equal(
    sourcePlayHref(f.core, { ...f.source, id: 'source&item=guess' }),
    '/play/?source=source%26item%3Dguess',
  );
});

test('player return destinations stay on the local library route', () => {
  const origin = 'https://library.example';
  assert.equal(
    playerReturnHref('/ui/?library=arcade&search=quiet', origin),
    '/ui/?library=arcade&search=quiet',
  );
  for (const value of [
    null,
    '',
    '//other.example/ui/',
    'https://other.example/ui/',
    'javascript:alert(1)',
    '/ui/../api/v1/users',
    '/play/',
    '/ui/game',
    '/ui/\\other.example',
  ]) {
    assert.equal(playerReturnHref(value, origin), '/ui/');
  }
});

test('Flycast selection admits large standalone CDI and CHD through the shared disc limit', () => {
  const f = fixture();
  const profile: WebPlayerDescriptor = {
    profileVersion: 1,
    id: 'org.flycast.wasm-jit',
    name: 'Generated Flycast profile',
    systems: ['com.provenance.dreamcast'],
    runtime: 'retroarch-emscripten-esm',
    filesystem: 'memfs',
    threaded: false,
    saveCompletion: 'none',
    contentExtensions: ['cdi', 'chd', 'elf', 'zip'],
    maxContentBytes: 512 * 1024 ** 2,
    buildVersion: 'generated',
    loader: f.core.loader,
    wasm: f.core.wasm,
    assets: [],
  };
  const size = 818_114_917;
  const system = 'com.provenance.dreamcast';
  for (const id of ['org.flycast.wasm-jit', 'org.flycast.shil-vm']) {
    const core = { ...profile, id };
    for (const name of ['disc.cdi', 'disc.chd', 'DISC.CDI']) {
      assert.equal(supportedPlayer(core, system, name, 'rom', size), core);
      assert.ok(sourcePlayHref(core, { ...f.source, systemId: system, name, size }));
      assert.equal(supportedPlayer(core, system, name, 'rom', 2 * 1024 ** 3 + 1), undefined);
    }
    for (const name of ['disc.zip', 'game.elf'])
      assert.equal(supportedPlayer(core, system, name, 'rom', size), undefined);
  }
  assert.equal(
    supportedPlayer(
      { ...profile, id: 'org.libretro.parallel-dc' },
      system,
      'disc.cdi',
      'rom',
      size,
    ),
    undefined,
  );
});
