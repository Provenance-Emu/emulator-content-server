import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { DomainError } from '@ecs/domain';
import { parsePlayerPackage } from '@ecs/plugins';
import type { TrustedPlayer } from '../src/player-catalog.js';
import { downloadCatalogPlayer, PinnedCopyGone } from '../src/player-download.js';

const loader = Buffer.from('export default async()=>({FS:{},callMain(){}});');
const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const files = [loader, wasm];

test('official mixed-case core filenames remain eligible under the upstream host policy', async (t) => {
  const core = entry();
  for (const resource of core.upstream.resources)
    resource.url = `https://web.libretro.com/DoubleCherryGB_libretro.${resource.file.endsWith('.wasm') ? 'wasm' : 'js'}`;
  t.mock.method(
    globalThis,
    'fetch',
    async (url: string) => new Response(url.endsWith('.wasm') ? wasm : loader),
  );
  const parsed = parsePlayerPackage(await downloadCatalogPlayer(core));
  assert.deepEqual(parsed.files.get('core.wasm'), wasm);
});

test('a changed packaged download is reported as an invalid request, not an internal error', async (t) => {
  const core: TrustedPlayer = entry();
  delete core.upstream;
  core.url = 'https://github.com/example/generated/releases/download/v1/core.ecsplayer';
  core.sha256 = '0'.repeat(64);
  const header = Buffer.from(
    JSON.stringify({
      manifest: entry().upstream.manifest,
      files: [
        { name: 'loader.js', size: loader.length },
        { name: 'core.wasm', size: wasm.length },
      ],
    }),
  );
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(header.length);
  const body = Buffer.concat([prefix, header, ...files]);
  core.downloadBytes = body.length;
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  await assert.rejects(
    downloadCatalogPlayer(core),
    (error: unknown) => error instanceof DomainError && error.status === 400,
  );
});
function entry(): TrustedPlayer & { upstream: NonNullable<TrustedPlayer['upstream']> } {
  return {
    id: 'org.example.upstream',
    name: 'Original generated player',
    systems: ['com.provenance.gb'],
    description: 'Generated fixture',
    available: true,
    reason: null,
    downloadBytes: loader.length + wasm.length,
    url: null,
    sha256: null,
    upstream: {
      manifest: {
        id: 'org.example.upstream',
        name: 'Original generated player',
        kind: 'player',
        version: '1',
        engine: 'ecs.plugin/1',
        apps: ['org.example.test'],
        player: {
          systems: ['com.provenance.gb'],
          module: 'core.wasm',
          web: {
            profileVersion: 1,
            runtime: 'retroarch-emscripten-esm',
            filesystem: 'memfs',
            threaded: false,
            saveCompletion: 'none',
            contentExtensions: ['gb'],
            maxContentBytes: 1024,
            buildVersion: 'generated',
            loader: { file: 'loader.js', sha256: hash(loader) },
            wasm: { file: 'core.wasm', sha256: hash(wasm) },
            assets: [],
          },
        },
      },
      resources: files.map((b, i) => ({
        url: `https://web.libretro.com/generated_libretro.${i ? 'wasm' : 'js'}`,
        file: i ? 'core.wasm' : 'loader.js',
        sha256: hash(b),
        sizeBytes: b.length,
      })),
    },
  };
}

test('pinned upstream resources assemble into a verified installable package', async (t) => {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'manual');
    const expected = entry().upstream.resources[count];
    const body = files[count++];
    assert.ok(expected);
    assert.ok(body);
    assert.equal(url, expected.url);
    return new Response(body);
  });
  const pkg = parsePlayerPackage(await downloadCatalogPlayer(entry()));
  assert.equal(count, 2);
  assert.equal(pkg.manifest.id, entry().id);
  assert.deepEqual(pkg.files.get('core.wasm'), wasm);
});
for (const mode of [
  'hash',
  'truncated',
  'oversize',
  'redirect-host',
  'redirect-http',
  'private-url',
  'mismatched-id',
] as const) {
  test(`upstream install rejects ${mode} before accepting software`, async (t) => {
    const core = entry();
    const first = core.upstream.resources[0];
    assert.ok(first);
    if (mode === 'private-url') first.url = 'https://127.0.0.1/core.js';
    if (mode === 'mismatched-id') core.upstream.manifest.id = 'org.example.other';
    let fetched = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      fetched++;
      if (mode.startsWith('redirect'))
        return new Response(null, {
          status: 302,
          headers: {
            location:
              mode === 'redirect-http'
                ? 'http://web.libretro.com/generated_libretro.js'
                : 'https://example.com/core.js',
          },
        });
      let body: Uint8Array = loader;
      if (mode === 'hash') body = Buffer.alloc(loader.length);
      if (mode === 'truncated') body = loader.subarray(1);
      if (mode === 'oversize') body = Buffer.concat([loader, Buffer.from([0])]);
      return new Response(body);
    });
    await assert.rejects(downloadCatalogPlayer(core));
    if (mode === 'private-url' || mode === 'mismatched-id') assert.equal(fetched, 0);
    else assert.equal(fetched, 1);
  });
}

const mirrorBase =
  'https://github.com/Provenance-Emu/emulator-content-server/releases/download/browser-core-mirror-2026.12.11.1';
const mirror = { base: mirrorBase, sha256: new Set(files.map(hash)) };

test('a mirrored pair installs from the mirror when the upstream files have moved on', async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(url);
    if (url.startsWith('https://web.libretro.com/')) return new Response(Buffer.from('newer'));
    if (url === `${mirrorBase}/loader.js`)
      return new Response(null, {
        status: 302,
        headers: { location: 'https://release-assets.githubusercontent.com/generated/loader' },
      });
    if (url === 'https://release-assets.githubusercontent.com/generated/loader')
      return new Response(loader);
    return new Response(wasm);
  });
  const parsed = parsePlayerPackage(await downloadCatalogPlayer(entry(), mirror));
  assert.deepEqual(parsed.files.get('loader.js'), loader);
  assert.deepEqual(parsed.files.get('core.wasm'), wasm);
  assert.ok(seen.every((url) => !url.startsWith('https://web.libretro.com/')));
});

test('a missing or changed mirror file falls back to the pinned upstream address', async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(url);
    if (url === `${mirrorBase}/loader.js`) return new Response(null, { status: 404 });
    if (url === `${mirrorBase}/core.wasm`) return new Response(Buffer.from('replaced'));
    return new Response(url.endsWith('.wasm') ? wasm : loader);
  });
  const parsed = parsePlayerPackage(await downloadCatalogPlayer(entry(), mirror));
  assert.deepEqual(parsed.files.get('core.wasm'), wasm);
  assert.equal(seen.filter((url) => url.startsWith('https://web.libretro.com/')).length, 2);
});

test('only the exact mirrored bytes are requested from the mirror', async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(url);
    return new Response(url.endsWith('.wasm') ? wasm : loader);
  });
  await downloadCatalogPlayer(entry(), { base: mirrorBase, sha256: new Set([hash(wasm)]) });
  assert.deepEqual(seen, [
    'https://web.libretro.com/generated_libretro.js',
    `${mirrorBase}/core.wasm`,
  ]);
  await assert.rejects(
    downloadCatalogPlayer(entry(), {
      base: 'https://github.com/example/other/releases/download/v1',
      sha256: new Set(files.map(hash)),
    }),
    /Untrusted emulator mirror/,
  );
});

test('a download cut short is a retry, not a copy that is no longer published', async (t) => {
  const cut = (length: number) =>
    new Response(loader.subarray(1), { headers: { 'content-length': String(length) } });
  t.mock.method(globalThis, 'fetch', async () => cut(loader.length));
  await assert.rejects(downloadCatalogPlayer(entry()), (error: unknown) => {
    assert.ok(error instanceof DomainError);
    assert.ok(!(error instanceof PinnedCopyGone));
    assert.match(error.message, /Try again/);
    return true;
  });
  // A smaller file than the pinned one is a different build.
  t.mock.method(globalThis, 'fetch', async () => cut(loader.length - 1));
  await assert.rejects(downloadCatalogPlayer(entry()), PinnedCopyGone);
});
