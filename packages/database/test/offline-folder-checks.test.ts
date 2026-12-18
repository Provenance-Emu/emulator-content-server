import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CatalogDatabase } from '../src/index.js';
import { sourceRowReads } from './query-plans.js';

function file(relativePath: string) {
  return {
    relativePath,
    displayName: relativePath.split('/').at(-1) ?? relativePath,
    size: 1,
    blocks: 1,
    kind: 'rom',
    systemId: 'com.provenance.nes',
    availability: 'local' as const,
  };
}

test('an offline folder check counts and marks files without reading every file record', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ecs-offline-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new CatalogDatabase(join(root, 'library.sqlite'));
  t.after(() => db.close());
  const owner = db.createUser({ username: 'owner', passwordHash: 'generated', actorId: 'fixture' });
  const library = db.createLibrary(owner.id, 'External drive');
  const folder = db.createContentRoot({
    path: join(root, 'games'),
    label: 'games',
    libraryId: library.id,
    actorId: owner.id,
  });
  const files = Array.from({ length: 200 }, (_, i) => file(`Games/game-${i}.nes`));
  db.applyInspection({ rootId: folder.id, actorId: owner.id, online: true, files });
  const raw = (db as unknown as { db: DatabaseSync }).db;
  const changeCount = () =>
    db.changes({
      after: 0,
      limit: 5000,
      libraryIds: [library.id],
      includeSensitive: true,
      itemId: null,
    }).changes.length;
  const changesBefore = changeCount();

  // The drive is unplugged: the first check marks every file offline...
  const first = sourceRowReads(raw, () =>
    db.applyInspection({ rootId: folder.id, actorId: owner.id, online: false, files: [] }),
  );
  assert.equal(first.result, 200);
  assert.ok(db.listSources(folder.id).every((source) => source.availability === 'offline'));
  assert.equal(changeCount() - changesBefore, 200);
  assert.deepEqual(first.reads, [], 'marking offline reads only files that are still reachable');

  // ...and the checks that repeat while it stays unplugged read no file records at all.
  const again = sourceRowReads(raw, () =>
    db.applyInspection({ rootId: folder.id, actorId: owner.id, online: false, files: [] }),
  );
  assert.equal(again.result, 200);
  assert.equal(changeCount() - changesBefore, 200);
  assert.deepEqual(again.reads, []);
});
