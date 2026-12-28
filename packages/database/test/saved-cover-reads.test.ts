import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CatalogDatabase } from '../src/index.js';
import { savedFileReads } from './query-plans.js';

type Match = Parameters<CatalogDatabase['saveSourceMatch']>[3];

test('listing and counting a folder never reads the saved covers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-cover-reads-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = new CatalogDatabase(join(dir, 'library.sqlite'));
  t.after(() => db.close());
  const owner = db.createUser({ username: 'owner', passwordHash: 'generated', actorId: 'fixture' });
  const library = db.createLibrary(owner.id, 'Drive');
  const folder = db.createContentRoot({
    path: join(dir, 'games'),
    label: 'games',
    libraryId: library.id,
    actorId: owner.id,
  });
  db.applyInspection({
    rootId: folder.id,
    actorId: owner.id,
    online: true,
    files: ['a.nes', 'b.nes', 'c.nes'].map((name) => ({
      relativePath: name,
      displayName: name,
      size: 1,
      blocks: 1,
      kind: 'rom',
      systemId: 'com.provenance.nes',
      availability: 'local' as const,
    })),
  });
  const [a, b] = db.listSources(folder.id);
  assert.ok(a && b);
  const cover = new Uint8Array(200_000).fill(7);
  const selection = (kind: string, id = kind) =>
    ({
      id,
      providerId: 'fixture',
      providerName: 'Fixture',
      kind,
      title: 'Saved title',
      confidence: 1,
      metadata: {},
    }) as unknown as Match;
  db.saveSourceMatch(a.id, 0, 'artwork', selection('artwork'), cover, owner.id);
  // A cover chosen but not stored (a link only) is not a saved cover.
  db.saveSourceMatch(b.id, 0, 'artwork', selection('artwork'), null, owner.id);
  db.saveSourceMatch(b.id, 1, 'metadata', selection('metadata'), null, owner.id);
  const digest = createHash('sha256').update(cover).digest('hex');
  const raw = (db as unknown as { db: DatabaseSync }).db;

  const listed = savedFileReads(raw, () => db.listSources(folder.id));
  assert.deepEqual(
    listed.result.map((source) => [source.relativePath, source.artworkVersion ?? null]),
    [
      ['a.nes', digest],
      ['b.nes', null],
      ['c.nes', null],
    ],
  );
  assert.deepEqual(listed.reads, []);

  const counted = savedFileReads(raw, () => db.libraryJobs.coverage(folder.id));
  assert.deepEqual(
    { ...counted.result },
    { games: 3, withDetails: 1, withCover: 1, unavailable: 0 },
  );
  assert.deepEqual(counted.reads, []);

  const one = savedFileReads(raw, () => [
    db.sourceMatchContentDigest(a.id, 'artwork'),
    db.sourceMatchContentDigest(b.id, 'artwork'),
    db.getSource(a.id)?.artworkVersion,
  ]);
  assert.deepEqual(one.result, [digest, null, digest]);
  assert.deepEqual(one.reads, []);

  // Replacing and removing a cover keep the digest index in step.
  const next = new Uint8Array(1000).fill(9);
  db.saveSourceMatch(a.id, 1, 'artwork', selection('artwork', 'another'), next, owner.id);
  assert.equal(
    db.sourceMatchContentDigest(a.id, 'artwork'),
    createHash('sha256').update(next).digest('hex'),
  );
  db.saveSourceMatch(a.id, 2, 'artwork', null, null, owner.id);
  assert.equal(db.sourceMatchContentDigest(a.id, 'artwork'), null);
  assert.equal(db.libraryJobs.coverage(folder.id).withCover, 0);
});
