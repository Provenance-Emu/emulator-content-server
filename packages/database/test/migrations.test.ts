import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { DomainError } from '@ecs/domain';
import { CatalogDatabase, MIGRATIONS, pendingMigrations, SCHEMA_VERSION } from '../src/index.js';
import { companionDirectory, companionExtension, companionStem } from '../src/source-companions.js';

function registerCompanionFunctions(prior: DatabaseSync): void {
  prior.function('ecs_companion_parent', { deterministic: true }, (value) =>
    companionDirectory(String(value ?? '')),
  );
  prior.function('ecs_companion_stem', { deterministic: true }, (value) =>
    companionStem(String(value ?? '')),
  );
  prior.function('ecs_companion_extension', { deterministic: true }, (value) =>
    companionExtension(String(value ?? '')),
  );
}

function unsupported(error: unknown): boolean {
  return error instanceof DomainError && error.code === 'migration';
}

test('a missing ledger runs every migration and an applied prefix runs the rest', () => {
  assert.deepEqual(pendingMigrations(null), MIGRATIONS);
  const everything = new Set(MIGRATIONS.map((entry) => entry.version));
  assert.deepEqual(pendingMigrations(everything), []);
  for (let applied = 1; applied < MIGRATIONS.length; applied += 1) {
    const prefix = new Set(MIGRATIONS.slice(0, applied).map((entry) => entry.version));
    assert.deepEqual(pendingMigrations(prefix), MIGRATIONS.slice(applied));
  }
});

test('a ledger this build cannot explain is refused instead of guessed', () => {
  assert.throws(() => pendingMigrations(new Set()), unsupported);
  assert.throws(() => pendingMigrations(new Set([SCHEMA_VERSION + 1])), unsupported);
  assert.throws(
    () => pendingMigrations(new Set([...MIGRATIONS.map((entry) => entry.version), 9999])),
    unsupported,
  );
  const second = MIGRATIONS[1];
  if (second) {
    assert.throws(() => pendingMigrations(new Set([second.version])), unsupported);
  }
});

test('an existing catalog opens twice without reapplying a migration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-migrate-'));
  const filename = join(dir, 'library.sqlite');
  try {
    const first = new CatalogDatabase(filename);
    const user = first.createUser({
      username: 'owner',
      passwordHash: 'not-a-password-hash',
      actorId: 'test',
    });
    const library = first.createLibrary(user.id, 'Library');
    first.close();

    const second = new CatalogDatabase(filename);
    try {
      assert.equal(second.integrity(), 'ok');
      assert.equal(second.getLibrary(library.id)?.name, 'Library');
    } finally {
      second.close();
    }

    const inspect = new DatabaseSync(filename);
    try {
      const rows = inspect.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
      assert.deepEqual(
        rows.map((row) => Number((row as { version: number }).version)),
        MIGRATIONS.map((entry) => entry.version),
      );
    } finally {
      inspect.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a database left at an earlier version is upgraded and keeps its rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-migrate-'));
  const filename = join(dir, 'library.sqlite');
  const first = MIGRATIONS[0];
  assert.ok(first);
  try {
    const earlier = new DatabaseSync(filename);
    earlier.exec(first.sql);
    earlier
      .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(first.version, new Date().toISOString());
    earlier
      .prepare(
        'INSERT INTO users (id, username, password_hash, is_owner, created_at) VALUES (?, ?, ?, 1, ?)',
      )
      .run('owner-1', 'owner', 'not-a-password-hash', new Date().toISOString());
    earlier.close();

    const upgraded = new CatalogDatabase(filename);
    try {
      assert.equal(upgraded.integrity(), 'ok');
      assert.deepEqual(upgraded.listContentRoots(), [], 'the newer table exists after the upgrade');
      assert.deepEqual(upgraded.listStorageLocations(), []);
      assert.equal(upgraded.writeLocation(), null);
      const saved = upgraded.createContentRoot({
        path: '/not/read/by/this/test',
        label: 'Shelf',
        libraryId: null,
        actorId: 'owner-1',
      });
      assert.equal(upgraded.getContentRoot(saved.id)?.label, 'Shelf');
    } finally {
      upgraded.close();
    }

    const inspect = new DatabaseSync(filename);
    try {
      const user = inspect.prepare('SELECT username FROM users WHERE id = ?').get('owner-1');
      assert.equal((user as { username: string }).username, 'owner');
      const versions = inspect
        .prepare('SELECT version FROM schema_migrations ORDER BY version')
        .all()
        .map((row) => Number((row as { version: number }).version));
      assert.deepEqual(
        versions,
        MIGRATIONS.map((entry) => entry.version),
      );
    } finally {
      inspect.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a tampered ledger is a hard error rather than a partial upgrade', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-migrate-'));
  const filename = join(dir, 'library.sqlite');
  try {
    const created = new CatalogDatabase(filename);
    created.ensureServer('Living Room');
    created.close();

    const forward = new DatabaseSync(filename);
    forward
      .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(9999, new Date().toISOString());
    forward.close();
    assert.throws(() => new CatalogDatabase(filename), unsupported);

    const emptied = new DatabaseSync(filename);
    emptied.prepare('DELETE FROM schema_migrations').run();
    emptied.close();
    assert.throws(() => new CatalogDatabase(filename), unsupported);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('version 8 upgrades preserve identities while only explicit startup recovery interrupts scans', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-v8-'));
  const filename = join(dir, 'catalog.sqlite');
  try {
    const prior = new DatabaseSync(filename);
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 8)) {
      prior.exec(migration.sql);
      prior
        .prepare('INSERT INTO schema_migrations VALUES (?, ?)')
        .run(migration.version, '2026-10-20T00:00:00Z');
    }
    prior.exec(`INSERT INTO users VALUES ('owner','owner','fixture',1,'now');
      INSERT INTO libraries VALUES ('library','Library','owner',1,'now',NULL);
      INSERT INTO content_roots VALUES ('root','/never/probed','Shelf','library','now');
      INSERT INTO source_files VALUES ('source','root','generated','Generated',1,1,'rom',NULL,'local','now');`);
    prior.close();
    const actor = {
      kind: 'user',
      userId: 'owner',
      username: 'owner',
      isOwner: true,
      tokenKind: 'session',
      deviceId: null,
      scopes: ['read'],
    } as const;
    const first = new CatalogDatabase(filename);
    assert.equal(first.getSource('source')?.rootId, 'root');
    const summary = first.listContentRootSummaries({ actor: { ...actor, scopes: ['read'] } })[0];
    assert.equal(summary?.scanState, 'unknown');
    assert.equal(summary.indexedFileCount, 1);
    first.beginRootScan('root');
    first.close();
    for (let open = 0; open < 2; open++) {
      const reopened = new CatalogDatabase(filename);
      assert.equal(
        reopened.listContentRootSummaries({ actor: { ...actor, scopes: ['read'] } })[0]?.scanState,
        open === 0 ? 'pending' : 'failed',
      );
      assert.equal(reopened.recoverInterruptedRootScans(), open === 0 ? 1 : 0);
      const recovered = reopened.listContentRootSummaries({
        actor: { ...actor, scopes: ['read'] },
      })[0];
      assert.equal(recovered?.scanState, 'failed');
      assert.equal(recovered.scanError, 'Scan interrupted. Retry scan.');
      assert.ok(recovered.lastScanCompletedAt);
      assert.equal(reopened.getSource('source')?.id, 'source');
      assert.equal(reopened.getContentRoot('root')?.libraryId, 'library');
      assert.equal(reopened.integrity(), 'ok');
      reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('version 11 upgrades saved selections and source rows twice without exposing filesystem facts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-v11-'));
  const filename = join(dir, 'catalog.sqlite');
  try {
    const prior = new DatabaseSync(filename);
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 11)) {
      prior.exec(migration.sql);
      prior.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(migration.version, 'now');
    }
    prior.exec(`INSERT INTO users VALUES ('owner','owner','fixture',1,'now');
      INSERT INTO libraries VALUES ('library','Library','owner',1,'now',NULL);
      INSERT INTO content_roots(id,path,label,library_id,created_at) VALUES ('root','/never/probed','Shelf','library','now');
      INSERT INTO source_files(id,root_id,relative_path,display_name,size,blocks,kind,availability,scanned_at)
        VALUES ('source','root','generated','Generated',1,1,'rom','local','now');
      INSERT INTO source_match_state VALUES ('source',7);
      INSERT INTO source_match_selections(source_id,kind,selection_json,content)
        VALUES ('source','metadata','{"id":"saved","kind":"metadata","title":"Saved title"}',NULL);`);
    prior.close();
    for (let open = 0; open < 2; open++) {
      const upgraded = new CatalogDatabase(filename);
      try {
        assert.equal(upgraded.getSource('source')?.title, 'Saved title');
        assert.equal(upgraded.sourceMatches('source').revision, 7);
        assert.equal(upgraded.sourceMatches('source').matches[0]?.id, 'saved');
        const source = upgraded.getSource('source');
        assert.ok(source);
        assert.equal('filesystemIdentity' in source, false);
        assert.equal(upgraded.integrity(), 'ok');
      } finally {
        upgraded.close();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('version 12 upgrades identity and saved snapshots before opening twice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-v12-'));
  const filename = join(dir, 'catalog.sqlite');
  try {
    const prior = new DatabaseSync(filename);
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 12)) {
      prior.exec(migration.sql);
      prior.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(migration.version, 'now');
    }
    prior.exec(`INSERT INTO users VALUES ('owner','owner','fixture',1,'now');
      INSERT INTO libraries VALUES ('library','Library','owner',1,'now',NULL);
      INSERT INTO content_roots(id,path,label,library_id,created_at) VALUES ('root','/never/probed','Shelf','library','now');
      INSERT INTO source_files(id,root_id,relative_path,display_name,size,blocks,kind,availability,scanned_at,filesystem_identity,mtime_ms)
        VALUES ('source','root','generated','Generated',1,1,'rom','local','now','1:2:3',42);
      INSERT INTO source_match_state VALUES('source',7);
      INSERT INTO source_match_selections(source_id,kind,selection_json,content)
        VALUES('source','artwork','{"id":"saved-art","kind":"artwork"}',X'00010203');`);
    prior.close();
    for (let open = 0; open < 2; open++) {
      const upgraded = new CatalogDatabase(filename);
      try {
        assert.equal(upgraded.getSource('source')?.id, 'source');
        assert.equal(upgraded.sourceMatches('source').revision, 7);
        assert.deepEqual(
          upgraded.sourceMatchContent('source', 'artwork'),
          new Uint8Array([0, 1, 2, 3]),
        );
        assert.equal(upgraded.inspectionMoveCandidates('root')[0]?.filesystemIdentity, '1:2:3');
        assert.equal(upgraded.getSourceOrganizationPolicy('root'), null);
        assert.equal(upgraded.integrity(), 'ok');
      } finally {
        upgraded.close();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('version 19 preserves selection bytes, backfills artwork roles, and opens repeatedly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-v19-'));
  const filename = join(dir, 'catalog.sqlite');
  try {
    const prior = new DatabaseSync(filename);
    registerCompanionFunctions(prior);
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 18)) {
      prior.exec(migration.sql);
      prior.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(migration.version, 'now');
    }
    const savedJson = '{ "id" : "legacy-art", "kind" : "artwork" }';
    const savedBytes = Buffer.from([0, 1, 127, 255]);
    prior.exec(`INSERT INTO users VALUES ('owner','owner','fixture',1,'now');
      INSERT INTO libraries VALUES ('library','Library','owner',1,'now',NULL);
      INSERT INTO content_roots(id,path,label,library_id,created_at) VALUES ('root','/never-probed','Shelf','library','now');
      INSERT INTO source_files(id,root_id,relative_path,display_name,size,blocks,kind,availability,scanned_at)
        VALUES ('source','root','generated','Generated',1,1,'rom','local','now');`);
    prior.prepare('INSERT INTO source_match_state VALUES (?,?)').run('source', 4);
    prior
      .prepare(
        'INSERT INTO source_match_selections(source_id,kind,selection_json,content) VALUES(?,?,?,?)',
      )
      .run('source', 'artwork', savedJson, savedBytes);
    prior.close();
    for (let open = 0; open < 2; open++) {
      const upgraded = new CatalogDatabase(filename);
      try {
        assert.equal(upgraded.sourceMatches('source').revision, 4);
        assert.equal(upgraded.sourceMatches('source').matches[0]?.artworkRole, 'front');
        assert.deepEqual(
          upgraded.sourceMatchContent('source', 'artwork'),
          new Uint8Array(savedBytes),
        );
        const raw = new DatabaseSync(filename, { readOnly: true });
        assert.equal(
          raw
            .prepare('SELECT selection_json FROM source_match_selections WHERE source_id=?')
            .get('source')?.selection_json,
          savedJson,
        );
        raw.close();
        assert.equal(upgraded.integrity(), 'ok');
      } finally {
        upgraded.close();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('versions 27 and 28 add play history and save imports to a catalog that has rows, and open twice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-migrate-'));
  const filename = join(dir, 'library.sqlite');
  try {
    const earlier = new DatabaseSync(filename);
    registerCompanionFunctions(earlier);
    earlier.function('ecs_sha256', { deterministic: true }, (value) =>
      value instanceof Uint8Array ? createHash('sha256').update(value).digest('hex') : null,
    );
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 26)) {
      earlier.exec(migration.sql);
      earlier
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(migration.version, '2026-11-20T00:00:00Z');
    }
    earlier
      .prepare(
        'INSERT INTO users (id, username, password_hash, is_owner, created_at) VALUES (?, ?, ?, 1, ?)',
      )
      .run('owner-1', 'owner', 'not-a-password-hash', '2026-11-20T00:00:00Z');
    earlier.close();

    for (const round of [1, 2]) {
      const catalog = new CatalogDatabase(filename);
      try {
        assert.equal(catalog.integrity(), 'ok');
        assert.equal(catalog.listUsers()[0]?.username, 'owner', `round ${round}`);
      } finally {
        catalog.close();
      }
    }
    const inspect = new DatabaseSync(filename);
    try {
      assert.deepEqual(
        { ...inspect.prepare('SELECT COUNT(*) AS n FROM play_history').get() },
        {
          n: 0,
        },
      );
      assert.deepEqual(
        { ...inspect.prepare('SELECT COUNT(*) AS n FROM save_imports').get() },
        {
          n: 0,
        },
      );
      const indexes = inspect
        .prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index'
          AND name IN ('items_md5', 'assets_md5', 'source_fingerprints_md5')`)
        .get();
      assert.equal((indexes as { n: number }).n, 3);
      const ledger = inspect.prepare('SELECT MAX(version) AS v FROM schema_migrations').get();
      assert.equal((ledger as { v: number }).v, SCHEMA_VERSION);
    } finally {
      inspect.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('version 31 indexes live files of a catalog that already has them, and opens twice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-migrate-'));
  const filename = join(dir, 'library.sqlite');
  try {
    const seed = new CatalogDatabase(filename);
    const owner = seed.createUser({
      username: 'owner',
      passwordHash: 'generated',
      actorId: 'fixture',
    });
    const library = seed.createLibrary(owner.id, 'Drive');
    const root = seed.createContentRoot({
      path: join(dir, 'games'),
      label: 'games',
      libraryId: library.id,
      actorId: owner.id,
    });
    seed.applyInspection({
      rootId: root.id,
      actorId: owner.id,
      online: true,
      files: ['a.nes', 'b.nes'].map((name) => ({
        relativePath: name,
        displayName: name,
        size: 1,
        blocks: 1,
        kind: 'rom',
        systemId: 'com.provenance.nes',
        availability: 'local' as const,
      })),
    });
    seed.close();
    // Version 31 only adds an index, so removing it and its ledger entry is exactly a
    // version-30 catalog that has files in it.
    const earlier = new DatabaseSync(filename);
    earlier.exec(
      'DROP INDEX source_files_root_live; DROP INDEX source_match_selections_digest; DELETE FROM schema_migrations WHERE version >= 31',
    );
    earlier.close();

    for (const round of [1, 2]) {
      const catalog = new CatalogDatabase(filename);
      try {
        assert.equal(catalog.integrity(), 'ok');
        assert.deepEqual(
          catalog.listSources(root.id).map((source) => source.relativePath),
          ['a.nes', 'b.nes'],
          `round ${round}`,
        );
        assert.equal(
          catalog.applyInspection({ rootId: root.id, actorId: owner.id, online: false, files: [] }),
          2,
        );
      } finally {
        catalog.close();
      }
    }
    const inspect = new DatabaseSync(filename);
    try {
      const index = inspect
        .prepare(
          `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='source_files_root_live'`,
        )
        .get();
      assert.equal((index as { n: number }).n, 1);
      const ledger = inspect.prepare('SELECT MAX(version) AS v FROM schema_migrations').get();
      assert.equal((ledger as { v: number }).v, SCHEMA_VERSION);
    } finally {
      inspect.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
