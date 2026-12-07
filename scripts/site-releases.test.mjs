import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDate, formatSize, groupReleases } from '../docs/site/releases.js';

const download = 'https://github.com/Provenance-Emu/emulator-content-server/releases/download';
const sha = (letter) => letter.repeat(40);

function release(tag, names, extra = {}) {
  return {
    tag_name: tag,
    html_url: `https://example.invalid/${tag}`,
    published_at: '2026-11-01T00:00:00Z',
    prerelease: true,
    draft: false,
    target_commitish: 'main',
    body: '',
    assets: names.map((name) => ({
      name,
      size: 2097152,
      updated_at: extra.published_at ?? '2026-11-01T00:00:00Z',
      browser_download_url: `${download}/${tag}/${name}`,
    })),
    ...extra,
  };
}

const installers = (version) => [
  `Emulation-Server-${version}-macos-arm64.dmg`,
  `Emulation-Server-${version}-windows-x64.msi`,
  `Emulation-Server-${version}-linux-x64.deb`,
  `Emulation-Server-${version}-linux-x64.AppImage`,
  'SHA256SUMS.txt',
];

test('the download widget sorts releases into nightlies, app releases and the SDK', () => {
  const rolling = release('nightly', installers('nightly'), {
    // GitHub keeps the first publication date and the original tag target.
    target_commitish: sha('0'),
    body: `built from commit [aaaaaaa](https://github.com/x/y/commit/${sha('a')}).`,
  });
  for (const asset of rolling.assets) asset.updated_at = '2026-12-07T20:43:09Z';
  const groups = groupReleases([
    release('0.1.8', ['EmulatorContentClient.xcframework.zip'], { prerelease: false }),
    release('0.1.10', ['EmulatorContentClient.xcframework.zip'], { prerelease: false }),
    rolling,
    release('nightly-2026.12.07', installers('nightly'), { target_commitish: sha('a') }),
    release('nightly-2026.12.05', installers('nightly'), { target_commitish: sha('b') }),
    release('nightly-2026.12.06', installers('nightly'), { target_commitish: sha('c') }),
    release('v0.1.5-alpha.1', installers('0.1.5-alpha.1'), {
      published_at: '2026-10-28T07:00:00Z',
    }),
    release('v0.1.6-alpha.1', installers('0.1.6-alpha.1'), {
      published_at: '2026-10-28T18:00:00Z',
    }),
    release('v0.1.7-alpha.1', installers('0.1.7-alpha.1'), { draft: true }),
    release('v0.1.6-cores.1', ['pcsx_rearmed_libretro.zip']),
    release('browser-core-atari800-2026.10.31.2', ['atari800.zip']),
  ]);

  assert.equal(groups.nightly.commit, 'aaaaaaa');
  assert.equal(groups.nightly.date, '2026-12-07T20:43:09Z');
  assert.equal(
    groups.nightly.files.windowsDesktop.url,
    `${download}/nightly/Emulation-Server-nightly-windows-x64.msi`,
  );
  // The snapshot of the commit the rolling nightly already serves is not repeated.
  assert.deepEqual(
    groups.nightlies.map((build) => build.tag),
    ['nightly-2026.12.06', 'nightly-2026.12.05'],
  );
  assert.equal(groups.release.tag, 'v0.1.6-alpha.1');
  assert.deepEqual(
    groups.releases.map((build) => build.tag),
    ['v0.1.5-alpha.1'],
  );
  assert.equal(groups.sdk.version, '0.1.10');
});

test('a repository without builds leaves every group empty', () => {
  assert.deepEqual(groupReleases([]), {
    nightly: undefined,
    nightlies: [],
    release: undefined,
    releases: [],
    sdk: undefined,
  });
});

test('dates and sizes read plainly', () => {
  assert.equal(formatDate('2026-12-07T23:59:00Z'), 'December 7, 2026');
  assert.equal(formatSize(7840380), '7.5 MB');
  assert.equal(formatSize(2048), '2 KB');
});
