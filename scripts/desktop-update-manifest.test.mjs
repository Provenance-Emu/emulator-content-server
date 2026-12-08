import assert from 'node:assert/strict';
import test from 'node:test';
import { updateFiles, updateManifest } from './desktop-update-manifest.mjs';

const date = '2026-12-08T00:00:00.000Z';
const commit = 'a'.repeat(40);

test('a nightly manifest names the rolling files and carries the commit', () => {
  const manifest = updateManifest({
    tag: 'nightly',
    version: `0.1.6+${commit}`,
    date,
    signatures: {
      'ecs-desktop-macos-arm64.app.tar.gz': 'mac-signature\n',
      'Emulation-Server-nightly-windows-x64.msi': 'windows-signature',
      'Emulation-Server-nightly-linux-x64.AppImage': 'linux-signature',
    },
  });
  assert.equal(manifest.version, `0.1.6+${commit}`);
  assert.equal(manifest.pub_date, date);
  assert.deepEqual(manifest.platforms['darwin-aarch64'], {
    signature: 'mac-signature',
    url: 'https://github.com/Provenance-Emu/emulator-content-server/releases/download/nightly/ecs-desktop-macos-arm64.app.tar.gz',
  });
  assert.match(manifest.platforms['windows-x86_64'].url, /nightly-windows-x64\.msi$/);
  assert.match(manifest.platforms['linux-x86_64'].url, /nightly-linux-x64\.AppImage$/);
});

test('a platform without a signature is left out', () => {
  const manifest = updateManifest({
    tag: 'v0.2.0',
    version: '0.2.0',
    date,
    signatures: { 'Emulation-Server-0.2.0-windows-x64.msi': 'windows-signature' },
  });
  assert.deepEqual(Object.keys(manifest.platforms), ['windows-x86_64']);
  assert.match(manifest.platforms['windows-x86_64'].url, /\/download\/v0\.2\.0\//);
});

test('nothing is written without a signature, a usable version, or a release tag', () => {
  assert.throws(() => updateManifest({ tag: 'nightly', version: '0.1.6', date, signatures: {} }));
  assert.throws(() =>
    updateManifest({ tag: 'nightly', version: 'nightly', date, signatures: { a: 'b' } }),
  );
  assert.throws(() => updateFiles('nightly-2026.12.08'));
});
