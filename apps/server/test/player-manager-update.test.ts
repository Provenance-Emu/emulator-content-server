import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DomainError } from '@ecs/domain';
import type { ServerContext } from '../src/context.js';
import { PlayerManager } from '../src/player-manager.js';
import { upstreamFixture } from './player-cache-fixture.js';

const id = 'org.example.updated';

function generated(revision: number) {
  const fixture = upstreamFixture(revision);
  const upstream = fixture.entry.upstream;
  assert.ok(upstream);
  fixture.entry.id = id;
  upstream.manifest.id = id;
  const header = Buffer.from(
    JSON.stringify({
      manifest: upstream.manifest,
      files: upstream.resources.map((resource) => ({
        name: resource.file,
        size: resource.sizeBytes,
      })),
    }),
  );
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(header.length);
  return { ...fixture, bytes: Buffer.concat([prefix, header, ...fixture.files]) };
}

const bundled = Buffer.from('bundled with the newer version');
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function fixture(t: TestContext, listed: ReturnType<typeof generated>, fail = false) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ecs-player-update-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const context = {
    dataDir,
    playerProfiles: new Map(),
    defaultPlayerProfileId: null,
  } as unknown as ServerContext;
  const manager = new PlayerManager(context, new Map(), [listed.entry]);
  await manager.initialize();
  const network = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (fail) throw new Error('generated unavailable upstream');
    if (url.includes('bundled_libretro')) return new Response(bundled);
    return new Response(url.endsWith('.wasm') ? listed.wasm : listed.loader);
  });
  return { manager, context, network };
}

function installation(manager: PlayerManager) {
  const item = manager.view().items.find((item) => item.profile.id === id);
  assert.ok(item);
  return item;
}

test('an installed emulator that matches the list has no update and refuses one', async (t) => {
  const listed = generated(1);
  const f = await fixture(t, listed);
  await f.manager.install(listed.bytes);
  assert.equal(installation(f.manager).updateAvailable, false);
  await assert.rejects(
    f.manager.update(id),
    (error) => error instanceof DomainError && error.status === 409,
  );
  assert.equal(f.network.mock.callCount(), 0);
});

test('updating replaces the program and keeps settings and added system files', async (t) => {
  const older = generated(1),
    listed = generated(2);
  const f = await fixture(t, listed);
  await f.manager.install(older.bytes);
  await f.manager.systemFile(id, 'generated.bin', Buffer.from([1, 2, 3]));
  await f.manager.configure(id, { enabled: false });
  const before = installation(f.manager);
  assert.equal(before.updateAvailable, true);
  assert.notEqual(
    before.profile.wasm.sha256,
    listed.entry.upstream?.manifest.player?.web?.wasm.sha256,
  );

  await f.manager.update(id);

  const after = installation(f.manager);
  assert.equal(after.updateAvailable, false);
  assert.equal(after.profile.wasm.sha256, listed.entry.upstream?.manifest.player?.web?.wasm.sha256);
  assert.equal(after.enabled, false);
  assert.deepEqual(
    after.profile.assets.map((asset) => asset.name),
    before.profile.assets.map((asset) => asset.name),
  );
  assert.ok(after.profile.assets.some((asset) => asset.name === 'generated.bin'));
});

test('a failed download leaves the installed emulator as it was', async (t) => {
  const older = generated(1);
  const f = await fixture(t, generated(2), true);
  await f.manager.install(older.bytes);
  const before = installation(f.manager);
  await assert.rejects(f.manager.update(id));
  const after = installation(f.manager);
  assert.equal(after.profile.wasm.sha256, before.profile.wasm.sha256);
  assert.equal(after.updateAvailable, true);
});

test('a system file the owner added wins over one the newer version brings', async (t) => {
  const older = generated(1),
    listed = generated(2);
  const upstream = listed.entry.upstream;
  assert.ok(upstream?.manifest.player?.web);
  upstream.manifest.player.web.assets.push({
    name: 'Generated.bin',
    file: 'bundled.bin',
    sha256: sha256(bundled),
  });
  upstream.resources.push({
    url: 'https://web.libretro.com/bundled_libretro.wasm',
    file: 'bundled.bin',
    sha256: sha256(bundled),
    sizeBytes: bundled.length,
  });
  listed.entry.downloadBytes = (listed.entry.downloadBytes ?? 0) + bundled.length;
  const f = await fixture(t, listed);
  await f.manager.install(older.bytes);
  const own = Buffer.from([1, 2, 3]);
  await f.manager.systemFile(id, 'generated.bin', own);

  await f.manager.update(id);

  const after = installation(f.manager);
  assert.equal(after.updateAvailable, false);
  assert.deepEqual(
    after.profile.assets.map((asset) => [asset.name, asset.sha256]),
    [['generated.bin', sha256(own)]],
  );
});

test('two updates at once replace the emulator once and refuse the other', async (t) => {
  const older = generated(1),
    listed = generated(2);
  const f = await fixture(t, listed);
  await f.manager.install(older.bytes);
  await f.manager.systemFile(id, 'generated.bin', Buffer.from([1, 2, 3]));

  const results = await Promise.allSettled([f.manager.update(id), f.manager.update(id)]);

  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const refused = results.find((result) => result.status === 'rejected');
  assert.ok(refused?.reason instanceof DomainError && refused.reason.status === 409);
  const after = installation(f.manager);
  assert.equal(after.updateAvailable, false);
  assert.equal(after.profile.wasm.sha256, listed.entry.upstream?.manifest.player?.web?.wasm.sha256);
  assert.deepEqual(
    after.profile.assets.map((asset) => asset.name),
    ['generated.bin'],
  );
});

test('a download that is not the listed version is refused and nothing is replaced', async (t) => {
  const older = generated(1),
    listed = generated(2);
  const f = await fixture(t, listed);
  await f.manager.install(older.bytes);
  const cache = (f.manager as unknown as { packageCache: { download: () => Promise<Buffer> } })
    .packageCache;
  t.mock.method(cache, 'download', async () => generated(3).bytes);

  await assert.rejects(
    f.manager.update(id),
    (error) => error instanceof DomainError && error.status === 409,
  );

  const after = installation(f.manager);
  assert.equal(after.profile.wasm.sha256, older.entry.upstream?.manifest.player?.web?.wasm.sha256);
  assert.equal(after.updateAvailable, true);
});
