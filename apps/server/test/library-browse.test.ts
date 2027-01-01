import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import type { LightMyRequestResponse } from 'fastify';
import { libraryFixture } from './library-fixture.js';

test('ROM lookup searches by hash or normalized name within the authorized system', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    const byName = f.item('Pokémon, Red!');
    const md5 = 'a'.repeat(32);
    const byHash = f.catalog.createItem({
      libraryId: f.library.id,
      title: 'Different Filename',
      systemIdentifier: 'com.provenance.nes',
      md5,
      crc: null,
      actorId: f.owner.id,
    });
    f.item('Unrelated ROM');
    const url = `/api/v1/browse/find?libraryId=${f.library.id}&category=games&systemIds=com.provenance.nes`;
    const result = await f.app.inject({
      url: `${url}&names=pokemonred&md5=${md5}`,
      headers: f.auth,
    });
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(
      new Set(result.json().items.map((entry: { id: string }) => entry.id)),
      new Set([byName.id, byHash.id]),
    );
    assert.equal(
      (await f.app.inject({ url: `${url}&md5=invalid`, headers: f.auth })).statusCode,
      400,
    );
    assert.equal((await f.app.inject({ url: `${url}&md5=${md5}` })).statusCode, 401);
  } finally {
    await f.dispose();
  }
});

test('browse defaults to 50, pages original identities and validates bound filters', async () => {
  const f = await libraryFixture();
  try {
    const ids = new Set(
      Array.from({ length: 105 }, (_, i) => f.item(`Game ${i.toString().padStart(3, '0')}`).id),
    );
    const url = `/api/v1/browse?libraryId=${f.library.id}&category=games`;
    const first = await f.app.inject({ url, headers: f.auth });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().items.length, 50);
    assert.deepEqual(first.json().systemCounts, [{ systemId: 'com.provenance.nes', count: 105 }]);
    const selected = await f.app.inject({
      url: `${url}&systemIds=com.provenance.nes,unknown&systemId=missing`,
      headers: f.auth,
    });
    assert.equal(selected.statusCode, 200, selected.body);
    assert.equal(selected.json().items.length, 50);
    assert.deepEqual(selected.json().systemCounts, first.json().systemCounts);
    const cleared = await f.app.inject({
      url: `${url}&systemId=unknown&systemIds=`,
      headers: f.auth,
    });
    assert.equal(cleared.json().items.length, 50);
    const changedSelection = await f.app.inject({
      url: `${url}&systemIds=unknown&cursor=${first.json().nextCursor}`,
      headers: f.auth,
    });
    assert.equal(changedSelection.statusCode, 400);
    assert.equal(
      (await f.app.inject({ url: `${url}&systemIds=bad/identifier`, headers: f.auth })).statusCode,
      400,
    );
    for (const entry of first.json().items) {
      assert.equal(entry.entityType, 'item');
      assert.equal(entry.item.id, entry.id);
      assert.equal(entry.canUpload, true);
      assert.equal(entry.canAdopt, false);
      ids.delete(entry.id);
    }
    let cursor = first.json().nextCursor;
    while (cursor) {
      const page: LightMyRequestResponse = await f.app.inject({
        url: `${url}&cursor=${cursor}`,
        headers: f.auth,
      });
      assert.equal(page.statusCode, 200, page.body);
      for (const entry of page.json().items) {
        assert.ok(ids.delete(entry.id));
      }
      cursor = page.json().nextCursor;
    }
    assert.equal(ids.size, 0);
    assert.equal(
      (await f.app.inject({ url: `${url}&limit=100`, headers: f.auth })).json().items.length,
      100,
    );
    for (const suffix of [
      '&limit=0',
      '&limit=101',
      '&sort=no',
      '&cursor=no',
      `&search=${'x'.repeat(257)}`,
      '&unassigned=true',
      '&rootId=missing',
    ])
      assert.equal(
        (await f.app.inject({ url: url + suffix, headers: f.auth })).statusCode,
        suffix.includes('rootId') ? 404 : 400,
        suffix,
      );
    assert.equal(
      (await f.app.inject({ url: '/api/v1/browse?category=games', headers: f.auth })).statusCode,
      400,
    );
    assert.equal(
      (await f.app.inject({ url: `${url}&systemId=unknown`, headers: f.auth })).json().items.length,
      0,
    );
    assert.equal(
      (
        await f.app.inject({
          url: `${url}&sort=name_desc&cursor=${first.json().nextCursor}`,
          headers: f.auth,
        })
      ).statusCode,
      400,
    );
    assert.equal((await f.app.inject({ url, remoteAddress: '8.8.8.8' })).statusCode, 401);
  } finally {
    await f.dispose();
  }
});

test('long names remain pageable', async () => {
  const f = await libraryFixture();
  try {
    for (let i = 0; i < 4; i++) f.item('x'.repeat(10000) + i);
    let cursor: string | null = null;
    const ids = new Set<string>();
    do {
      const page: LightMyRequestResponse = await f.app.inject({
        url: `/api/v1/browse?libraryId=${f.library.id}&category=games&limit=1${cursor ? `&cursor=${cursor}` : ''}`,
        headers: f.auth,
      });
      assert.equal(page.statusCode, 200, page.body);
      ids.add(page.json().items[0].id);
      cursor = page.json().nextCursor;
      if (cursor) assert.ok(cursor.length < 4096);
    } while (cursor);
    assert.equal(ids.size, 4);
  } finally {
    await f.dispose();
  }
});

test('GameCube and Wii folder scans are visible to scoped browse and search', async () => {
  const f = await libraryFixture();
  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const path = join(f.base, 'shared');
    for (const [folder, name] of [
      ['Nintendo - GameCube', 'Generated Cube.gcm'],
      ['Nintendo - Wii', 'Generated Wii.rvz'],
      ['Nintendo - Wii', 'Generated Wii WIA.wia'],
      ['NES', 'Generated Unrelated.nes'],
    ] as const) {
      await mkdir(join(path, folder), { recursive: true });
      await writeFile(join(path, folder, name), 'generated');
    }
    const root = f.catalog.createContentRoot({
      path,
      label: 'shared',
      libraryId: f.library.id,
      actorId: f.owner.id,
    });
    f.catalog.applyInspection({
      rootId: root.id,
      actorId: f.owner.id,
      online: true,
      files: [
        {
          relativePath: 'Nintendo - Wii/Generated Wii.rvz',
          displayName: 'Generated Wii.rvz',
          size: 9,
          blocks: 1,
          kind: 'rom',
          systemId: 'com.provenance.nes',
          availability: 'local',
        },
      ],
    });
    const previouslyMisclassified = f.catalog.listSources(root.id)[0];
    assert.ok(previouslyMisclassified);
    const scan = await f.app.inject({
      method: 'POST',
      url: `/api/v1/roots/${root.id}/scan`,
      headers: f.auth,
    });
    assert.equal(scan.statusCode, 200, scan.body);
    assert.equal(f.catalog.getSource(previouslyMisclassified.id)?.systemId, 'com.provenance.wii');

    const device = await f.app.inject({
      method: 'POST',
      url: '/api/v1/device-tokens',
      headers: f.auth,
      payload: { name: 'Generated iCube', scopes: ['read'], expiresInSeconds: 3600 },
    });
    assert.equal(device.statusCode, 201);
    const headers = { authorization: `Bearer ${device.json().token}` };
    const libraries = await f.app.inject({ url: '/api/v1/browse-libraries', headers });
    assert.equal(libraries.statusCode, 200);
    assert.ok(libraries.json().items.some((entry: { id: string }) => entry.id === f.library.id));

    const url = `/api/v1/browse?libraryId=${f.library.id}&category=games&systemIds=com.provenance.gamecube,com.provenance.wii`;
    const page = await f.app.inject({ url, headers });
    assert.equal(page.statusCode, 200, page.body);
    assert.deepEqual(
      page
        .json()
        .items.map((row: { source: { name: string; systemId: string } }) => [
          row.source.name,
          row.source.systemId,
        ]),
      [
        ['Generated Cube.gcm', 'com.provenance.gamecube'],
        ['Generated Wii WIA.wia', 'com.provenance.wii'],
        ['Generated Wii.rvz', 'com.provenance.wii'],
      ],
    );
    const search = await f.app.inject({ url: `${url}&search=Wii%20WIA`, headers });
    assert.equal(search.statusCode, 200, search.body);
    assert.equal(search.json().items.length, 1);
    assert.equal(search.json().items[0].source.name, 'Generated Wii WIA.wia');
  } finally {
    await f.dispose();
  }
});

test('guest source content rejects known IDs outside read and item scope', async () => {
  const f = await libraryFixture();
  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { issueToken } = await import('@ecs/auth');
    const path = join(f.base, 'shared');
    await mkdir(path);
    await writeFile(join(path, 'generated.nes'), 'generated');
    const root = f.catalog.createContentRoot({
      path,
      label: 'shared',
      libraryId: f.library.id,
      actorId: f.owner.id,
    });
    await f.app.inject({ method: 'POST', url: `/api/v1/roots/${root.id}/scan`, headers: f.auth });
    const source = f.catalog.listSources(root.id)[0];
    assert.ok(source);
    const item = f.item('Guest target');
    for (const [capabilities, itemId, expected] of [
      [['read'], null, 200],
      [['write'], null, 404],
      [['read'], item.id, 404],
    ] as const) {
      const token = issueToken();
      f.catalog.createGuestGrant({
        tokenHash: token.hash,
        libraryId: f.library.id,
        itemId,
        capabilities: [...capabilities],
        expiresAt: '2099-01-01T00:00:00Z',
        createdBy: f.owner.id,
      });
      for (const method of ['GET', 'HEAD'] as const) {
        const response: LightMyRequestResponse = await f.app.inject({
          method,
          url: `/api/v1/sources/${source.id}/content`,
          headers: { authorization: `Bearer ${token.token}` },
        });
        assert.equal(response.statusCode, expected, `${capabilities} ${itemId} ${method}`);
      }
      const listing = await f.app.inject({
        url: '/api/v1/sources',
        headers: { authorization: `Bearer ${token.token}` },
      });
      assert.equal(listing.json().items.length, expected === 200 ? 1 : 0);
      assert.deepEqual(Object.keys(listing.json()), ['items']);
    }
  } finally {
    await f.dispose();
  }
});

test('revoked guest grant loses browse and sidebar access on the next request', async () => {
  const f = await libraryFixture();
  try {
    const item = f.item('Guest');
    f.asset(item.id, 'rom');
    const { issueToken } = await import('@ecs/auth');
    const token = issueToken();
    const grant = f.catalog.createGuestGrant({
      tokenHash: token.hash,
      libraryId: f.library.id,
      itemId: item.id,
      capabilities: ['read'],
      expiresAt: '2099-01-01T00:00:00Z',
      createdBy: f.owner.id,
    });
    const headers = { authorization: `Bearer ${token.token}` };
    const url = `/api/v1/browse?libraryId=${f.library.id}&category=games`;
    assert.equal((await f.app.inject({ url, headers })).json().items[0].id, item.id);
    assert.equal(
      (await f.app.inject({ url: '/api/v1/browse-libraries', headers })).json().items.length,
      1,
    );
    f.item('Owner only');
    const indexed = `/api/v1/browse/snapshot?libraryId=${f.library.id}&indexed=true`;
    const owner = await f.app.inject({ url: indexed, headers: f.auth });
    assert.equal(owner.json().itemCount, 2);
    const guest = await f.app.inject({
      url: indexed,
      headers: { ...headers, 'if-none-match': String(owner.headers.etag) },
    });
    assert.equal(guest.statusCode, 200);
    assert.equal(guest.json().itemCount, 1);
    assert.equal(guest.json().items[0].id, item.id);
    const revoked = await f.app.inject({
      method: 'DELETE',
      url: `/api/v1/guest-grants/${grant.id}`,
      headers: f.auth,
    });
    assert.equal(revoked.statusCode, 204);
    for (const route of [url, indexed, '/api/v1/browse-libraries'])
      assert.equal((await f.app.inject({ url: route, headers })).statusCode, 401);
  } finally {
    await f.dispose();
  }
});

test('item-scoped guests upload to their existing item but cannot create global items', async () => {
  const f = await libraryFixture();
  try {
    const item = f.item('Permitted');
    const { issueToken } = await import('@ecs/auth');
    const authFor = (itemId: string | null) => {
      const token = issueToken();
      f.catalog.createGuestGrant({
        tokenHash: token.hash,
        libraryId: f.library.id,
        itemId,
        capabilities: ['read', 'write'],
        expiresAt: '2099-01-01T00:00:00Z',
        createdBy: f.owner.id,
      });
      return { authorization: `Bearer ${token.token}` };
    };
    const scoped = authFor(item.id);
    const general = authFor(null);
    const payload = {
      libraryId: f.library.id,
      systemIdentifier: 'com.provenance.nes',
      title: 'New',
    };
    const denied = await f.app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: scoped,
      payload,
    });
    assert.equal(denied.statusCode, 403, denied.body);
    const created = await f.app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: general,
      payload,
    });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(
      (await f.app.inject({ url: '/api/v1/browse-libraries', headers: scoped })).json().items[0]
        .canCreateItems,
      false,
    );
    assert.equal(
      (await f.app.inject({ url: '/api/v1/browse-libraries', headers: general })).json().items[0]
        .canCreateItems,
      true,
    );
    const opened = await f.app.inject({
      method: 'POST',
      url: '/api/v1/uploads',
      headers: scoped,
      payload: { libraryId: f.library.id },
    });
    assert.equal(opened.statusCode, 201, opened.body);
    const bytes = Buffer.from('generated');
    const uploadId = opened.json().id;
    const sent = await f.app.inject({
      method: 'PUT',
      url: `/api/v1/uploads/${uploadId}/content`,
      headers: {
        ...scoped,
        'content-type': 'application/octet-stream',
        'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}`,
      },
      payload: bytes,
    });
    assert.equal(sent.statusCode, 204, sent.body);
    const completed = await f.app.inject({
      method: 'POST',
      url: `/api/v1/uploads/${uploadId}/complete`,
      headers: scoped,
      payload: {
        itemId: item.id,
        kind: 'rom',
        displayName: 'Generated',
        relativePath: 'generated.nes',
        baseRevision: 1,
      },
    });
    assert.equal(completed.statusCode, 201, completed.body);
    assert.equal(completed.json().itemId, item.id);
  } finally {
    await f.dispose();
  }
});

test('a snapshot lists the whole library at once and answers 304 while nothing changed', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    for (let i = 0; i < 230; i++) f.item(`Game ${i.toString().padStart(3, '0')}`);
    const url = `/api/v1/browse/snapshot?libraryId=${f.library.id}`;
    const first = await f.app.inject({ url, headers: f.auth });
    assert.equal(first.statusCode, 200, first.body);
    const snapshot = first.json();
    assert.equal(snapshot.itemCount, 230);
    assert.equal(snapshot.items.length, 230);
    assert.equal(snapshot.category, 'games');
    assert.equal(snapshot.libraryId, f.library.id);
    assert.deepEqual(snapshot.systemCounts, [{ systemId: 'com.provenance.nes', count: 230 }]);
    // Weak: the version names the JSON, which goes out as br, gzip or plain.
    assert.equal(first.headers.etag, `W/"${snapshot.version}"`);
    assert.match(String(first.headers['cache-control']), /no-cache/);
    assert.match(String(first.headers.vary), /accept-encoding/i);
    // The same rows, in the same order and shape, as paging through browse.
    const paged: unknown[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: LightMyRequestResponse = await f.app.inject({
        url: `/api/v1/browse?libraryId=${f.library.id}&category=games&limit=100${cursor ? `&cursor=${cursor}` : ''}`,
        headers: f.auth,
      });
      paged.push(...page.json().items);
      cursor = page.json().nextCursor;
    }
    assert.deepEqual(snapshot.items, paged);

    const same = await f.app.inject({
      url,
      headers: { ...f.auth, 'if-none-match': `W/"stale", ${first.headers.etag}` },
    });
    assert.equal(same.statusCode, 304);
    assert.equal(same.body, '');
    assert.equal(same.headers.etag, first.headers.etag);
    assert.match(String(same.headers.vary), /accept-encoding/i);
    // The comparison is weak, so the bare quoted version a client kept matches as well.
    const bare = await f.app.inject({
      url,
      headers: { ...f.auth, 'if-none-match': `"${snapshot.version}"` },
    });
    assert.equal(bare.statusCode, 304);

    f.item('Added Later');
    const changed = await f.app.inject({
      url,
      headers: { ...f.auth, 'if-none-match': String(first.headers.etag) },
    });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().itemCount, 231);
    assert.notEqual(changed.json().version, snapshot.version);

    const compressed = await f.app.inject({
      url,
      headers: { ...f.auth, 'accept-encoding': 'gzip' },
    });
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.ok(compressed.rawPayload.length < Buffer.byteLength(changed.body) / 4);

    for (const extra of ['cursor=abc', 'limit=10', 'played=recent', 'indexed=maybe'])
      assert.equal(
        (await f.app.inject({ url: `${url}&${extra}`, headers: f.auth })).statusCode,
        400,
        extra,
      );
    assert.equal(
      (await f.app.inject({ url: '/api/v1/browse/snapshot', headers: f.auth })).statusCode,
      400,
    );
    assert.equal((await f.app.inject({ url })).statusCode, 401);
    // Without credentials the answer is 401 even when the query is also wrong.
    assert.equal((await f.app.inject({ url: `${url}&limit=10` })).statusCode, 401);
  } finally {
    await f.dispose();
  }
});

test('a play gives the snapshot a new version and the row its play history', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    const played = f.item('Played Game');
    const other = f.item('Other Game');
    const url = `/api/v1/browse/snapshot?libraryId=${f.library.id}`;
    const before = await f.app.inject({ url, headers: f.auth });
    assert.equal(before.statusCode, 200, before.body);
    assert.ok(
      before.json().items.every((entry: Record<string, unknown>) => !('lastPlayedAt' in entry)),
    );
    const play = await f.app.inject({
      method: 'POST',
      url: '/api/v1/plays',
      headers: f.auth,
      payload: { itemId: played.id },
    });
    assert.equal(play.statusCode, 204, play.body);
    const after = await f.app.inject({
      url,
      headers: { ...f.auth, 'if-none-match': String(before.headers.etag) },
    });
    assert.equal(after.statusCode, 200, after.body);
    assert.notEqual(after.headers.etag, before.headers.etag);
    const rows = new Map(
      after.json().items.map((entry: { id: string }) => [entry.id, entry] as const),
    );
    assert.match(
      String((rows.get(played.id) as { lastPlayedAt?: string }).lastPlayedAt),
      /^\d{4}-/,
    );
    assert.equal('lastPlayedAt' in (rows.get(other.id) as object), false);
    // Counts an app kept reach the row, and change the version again.
    f.catalog.recordPlay(f.actor, { entityType: 'item', id: played.id }, undefined, {
      playCount: 3,
      secondsPlayed: 600,
    });
    const counted = await f.app.inject({
      url,
      headers: { ...f.auth, 'if-none-match': String(after.headers.etag) },
    });
    assert.equal(counted.statusCode, 200);
    const row = counted
      .json()
      .items.find((entry: { id: string }) => entry.id === played.id) as Record<string, unknown>;
    assert.equal(row.playCount, 3);
    assert.equal(row.secondsPlayed, 600);
    const unchanged = await f.app.inject({
      url,
      headers: { ...f.auth, 'if-none-match': String(counted.headers.etag) },
    });
    assert.equal(unchanged.statusCode, 304);
  } finally {
    await f.dispose();
  }
});

test('a saves snapshot lists the same files and parent games as paging', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    for (let i = 0; i < 3; i++) {
      const game = f.item(`Saved Game ${i}`);
      f.asset(game.id, 'battery_save');
      f.asset(game.id, 'save_state');
    }
    const snapshot = await f.app.inject({
      url: `/api/v1/browse/snapshot?libraryId=${f.library.id}&category=saves`,
      headers: f.auth,
    });
    assert.equal(snapshot.statusCode, 200, snapshot.body);
    const page = await f.app.inject({
      url: `/api/v1/browse?libraryId=${f.library.id}&category=saves&limit=100`,
      headers: f.auth,
    });
    assert.equal(snapshot.json().itemCount, 6);
    assert.deepEqual(snapshot.json().items, page.json().items);
    for (const entry of snapshot.json().items)
      assert.equal(entry.parentItem.id, entry.asset.itemId);
  } finally {
    await f.dispose();
  }
});

test('a snapshot offers each game its linked local copy without reading copies game by game', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    const path = join(f.base, 'linked-root');
    await mkdir(path);
    const root = f.catalog.createContentRoot({
      path,
      label: 'Linked',
      libraryId: f.library.id,
      actorId: f.owner.id,
    });
    const nes = 'com.provenance.nes';
    const games = Array.from({ length: 300 }, (_, i) =>
      f.item(`Game ${i.toString().padStart(3, '0')}`),
    );
    // Every fifth game in turn: a local copy and a second one, an offline copy, a disc set, no
    // copy, and a disc set with a missing disc. A few have a ROM of their own.
    const files: {
      relativePath: string;
      availability: 'local' | 'offline';
      groupAnchor?: string;
      groupMembers?: string[];
      game?: number;
    }[] = [];
    games.forEach((_, i) => {
      if (i % 5 === 0)
        files.push(
          { relativePath: `game ${i}.nes`, availability: 'local', game: i },
          { relativePath: `game ${i} (alt).nes`, availability: 'local', game: i },
        );
      if (i % 5 === 1)
        files.push({ relativePath: `gone ${i}.nes`, availability: 'offline', game: i });
      if (i % 5 === 2 || i % 5 === 4) {
        const members = [`disc ${i}.cue`, `disc ${i}.bin`];
        files.push(
          { relativePath: members[0] ?? '', availability: 'local', groupMembers: members, game: i },
          {
            relativePath: members[1] ?? '',
            availability: i % 5 === 4 ? 'offline' : 'local',
            groupAnchor: members[0],
          },
        );
      }
    });
    for (const file of files)
      if (file.availability === 'local') await writeFile(join(path, file.relativePath), 'x');
    f.catalog.applyInspection({
      rootId: root.id,
      actorId: f.owner.id,
      online: true,
      files: files.map((file) => ({
        relativePath: file.relativePath,
        displayName: file.relativePath,
        kind: 'rom',
        systemId: nes,
        size: 1,
        blocks: 1,
        availability: file.availability,
        groupAnchor: file.groupAnchor ?? null,
        groupMembers: file.groupMembers,
        groupError: null,
      })),
    });
    const byPath = new Map(
      f.catalog.listSources(root.id).map((source) => [source.relativePath, source]),
    );
    for (const file of files)
      if (file.game !== undefined) {
        const source = byPath.get(file.relativePath);
        const game = games[file.game];
        assert.ok(source && game, file.relativePath);
        f.catalog.linkGameSource(source.id, game.id, f.owner.id);
      }
    for (const game of games.slice(0, 3)) f.asset(game.id, 'rom');

    const perGame = { copies: 0, groups: 0, bulk: 0 };
    const { catalog } = f;
    const gameSourceCopies = catalog.gameSourceCopies.bind(catalog);
    const sourceGroup = catalog.sourceGroup.bind(catalog);
    const gameSourceCopiesFor = catalog.gameSourceCopiesFor.bind(catalog);
    catalog.gameSourceCopies = (id) => {
      perGame.copies++;
      return gameSourceCopies(id);
    };
    catalog.sourceGroup = (id) => {
      perGame.groups++;
      return sourceGroup(id);
    };
    catalog.gameSourceCopiesFor = (ids) => {
      perGame.bulk++;
      return gameSourceCopiesFor(ids);
    };
    const snapshot = await f.app.inject({
      url: `/api/v1/browse/snapshot?libraryId=${f.library.id}&includeRomDownload=true`,
      headers: f.auth,
    });
    assert.equal(snapshot.statusCode, 200, snapshot.body);
    assert.deepEqual(perGame, { copies: 0, groups: 0, bulk: 1 });
    const entries = (
      snapshot.json().items as {
        entityType: string;
        id: string;
        romDownload?: { romFileCount: number; linkedSource?: unknown };
      }[]
    ).filter((entry) => entry.entityType === 'item');
    assert.equal(entries.length, 300);

    // Each game offers what its own copies list as its first local linked file.
    let linked = 0;
    let grouped = 0;
    for (const entry of entries) {
      const response = await f.app.inject({
        url: `/api/v1/items/${entry.id}/rom-copies`,
        headers: f.auth,
      });
      assert.equal(response.statusCode, 200, response.body);
      const copy = (
        response.json().items as {
          kind: string;
          availability: string;
          name: string;
          grouped: boolean;
          sizeBytes: number;
        }[]
      ).find((candidate) => candidate.kind === 'source' && candidate.availability === 'local');
      const expected =
        entry.romDownload?.romFileCount === 0 && copy
          ? {
              filename: copy.name,
              grouped: copy.grouped,
              ...(copy.grouped ? {} : { sizeBytes: copy.sizeBytes }),
            }
          : undefined;
      assert.deepEqual(entry.romDownload?.linkedSource, expected, entry.id);
      if (expected) linked++;
      if (expected?.grouped) grouped++;
    }
    // 60 games with two copies and 60 complete disc sets, less the two with a ROM of their own.
    assert.equal(linked, 118);
    assert.equal(grouped, 59);

    // Pages answer the same, reading each page's copies at once too.
    perGame.copies = 0;
    perGame.groups = 0;
    perGame.bulk = 0;
    const paged: unknown[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: LightMyRequestResponse = await f.app.inject({
        url: `/api/v1/browse?libraryId=${f.library.id}&category=games&includeRomDownload=true&limit=100${cursor ? `&cursor=${cursor}` : ''}`,
        headers: f.auth,
      });
      assert.equal(page.statusCode, 200, page.body);
      paged.push(...page.json().items);
      cursor = page.json().nextCursor;
    }
    assert.deepEqual(perGame, { copies: 0, groups: 0, bulk: 3 });
    assert.deepEqual(snapshot.json().items, paged);
  } finally {
    await f.dispose();
  }
});

test('indexed snapshots filter on the server, reuse unchanged reads and expire after edits', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    const game = f.item('Zelda');
    f.item('Mario');
    const url =
      '/api/v1/browse/snapshot?libraryId=' +
      f.library.id +
      '&indexed=true&search=zel&systemIds=com.provenance.nes';
    let reads = 0;
    const read = f.catalog.readBrowse.bind(f.catalog);
    f.catalog.readBrowse = async (input) => {
      reads++;
      return read(input);
    };
    const first = await f.app.inject({ url, headers: f.auth });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(
      first.json().items.map((x: { id: string }) => x.id),
      [game.id],
    );
    const headers = { ...f.auth, 'if-none-match': String(first.headers.etag) };
    assert.equal((await f.app.inject({ url, headers })).statusCode, 304);
    assert.equal(reads, 1);
    assert.equal((await f.app.inject({ url })).statusCode, 401);
    const edited = await f.app.inject({
      method: 'PATCH',
      url: '/api/v1/items/' + game.id,
      headers: { ...f.auth, 'if-match': '"rev-1"' },
      payload: { title: 'Renamed' },
    });
    assert.equal(edited.statusCode, 200);
    const next = await f.app.inject({ url, headers });
    assert.equal(next.statusCode, 200);
    assert.equal(next.json().itemCount, 0);
    assert.equal(reads, 2);
  } finally {
    await f.dispose();
  }
});

test('oversized indexed snapshots keep a private validator without retaining the body', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    f.item('Large');
    const url = `/api/v1/browse/snapshot?libraryId=${f.library.id}&indexed=true`;
    let reads = 0;
    const read = f.catalog.readBrowse.bind(f.catalog);
    f.catalog.readBrowse = async (input) => {
      reads++;
      const page = await read(input);
      for (const row of page.items) {
        if (row.entityType === 'item') row.item.title = 'x'.repeat(13 * 1024 * 1024);
      }
      return page;
    };
    // Fill the body cache with small, distinct empty searches.
    const small = (i: number) =>
      f.app.inject({ url: `${url}&search=missing${i}`, headers: f.auth });
    for (let i = 0; i < 128; i++) assert.equal((await small(i)).statusCode, 200);
    reads = 0;
    const first = await f.app.inject({ url, headers: f.auth });
    assert.equal(first.statusCode, 200);
    assert.ok(first.body.length > 12 * 1024 * 1024);
    const headers = { ...f.auth, 'if-none-match': String(first.headers.etag) };
    const next = await f.app.inject({ url, headers });
    assert.equal(next.statusCode, 304);
    assert.equal(next.body, '');
    assert.equal((await small(0)).statusCode, 200);
    assert.equal(reads, 1);
    assert.equal((await f.app.inject({ url })).statusCode, 401);
    assert.equal((await f.app.inject({ url, headers: f.auth })).statusCode, 200);
    assert.equal(reads, 2);
    f.item('Second');
    assert.equal((await f.app.inject({ url, headers })).statusCode, 200);
    assert.equal(reads, 3);
  } finally {
    await f.dispose();
  }
});

test('large indexed snapshots reuse only the requested private compressed representation', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    const { issueToken } = await import('@ecs/auth');
    const shared = f.item('Large');
    f.asset(shared.id, 'rom');
    f.item('Private');
    const guest = issueToken();
    f.catalog.createGuestGrant({
      tokenHash: guest.hash,
      libraryId: f.library.id,
      itemId: shared.id,
      capabilities: ['read'],
      expiresAt: '2099-01-01T00:00:00Z',
      createdBy: f.owner.id,
    });
    let reads = 0;
    const read = f.catalog.readBrowse.bind(f.catalog);
    f.catalog.readBrowse = async (input) => {
      reads++;
      const page = await read(input);
      const row = page.items[0];
      if (row?.entityType === 'item') row.item.title = 'x'.repeat(13 * 1024 * 1024);
      return page;
    };
    const url = `/api/v1/browse/snapshot?indexed=true&libraryId=${f.library.id}`;
    const get = (encoding: string) =>
      f.app.inject({ url, headers: { ...f.auth, 'accept-encoding': encoding } });
    const first = await get('br');
    assert.equal(first.headers['content-encoding'], 'br');
    const repeat = await get('br, gzip');
    assert.equal(repeat.statusCode, 200);
    assert.equal(repeat.headers['content-encoding'], 'br');
    assert.equal(repeat.headers.etag, first.headers.etag);
    assert.deepEqual(repeat.rawPayload, first.rawPayload);
    assert.equal(reads, 1);
    assert.equal(
      (await f.app.inject({ url, headers: { 'accept-encoding': 'br' } })).statusCode,
      401,
    );
    const conditional = await f.app.inject({
      url,
      headers: { ...f.auth, 'accept-encoding': 'br', 'if-none-match': String(first.headers.etag) },
    });
    assert.equal(conditional.statusCode, 304);
    assert.equal(conditional.body, '');
    assert.equal(reads, 1);
    const scoped = await f.app.inject({
      url,
      headers: { authorization: `Bearer ${guest.token}`, 'accept-encoding': 'br' },
    });
    assert.equal(scoped.statusCode, 200);
    assert.equal(reads, 2);
    assert.notEqual(scoped.headers.etag, first.headers.etag);
    const visible = JSON.parse(brotliDecompressSync(scoped.rawPayload).toString());
    assert.equal(visible.itemCount, 1);
    assert.equal(visible.items[0].id, shared.id);
    const gzip = await get('br;q=0, gzip');
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(gzip.rawPayload), brotliDecompressSync(first.rawPayload));
    assert.equal(reads, 3);
    assert.equal((await get('identity')).headers['content-encoding'], undefined);
    f.item('Second');
    const fresh = await get('gzip');
    assert.notEqual(fresh.headers.etag, first.headers.etag);
    assert.equal(JSON.parse(gunzipSync(fresh.rawPayload).toString()).itemCount, 3);
  } finally {
    await f.dispose();
  }
});

test('late compression cannot displace a newer indexed snapshot', async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const f = await libraryFixture({ localTrust: false }, (app) => {
    app.addHook('onSend', async (request, reply, body) => {
      if (request.headers['x-hold-compressed'] && reply.hasHeader('content-encoding')) {
        started();
        await gate;
      }
      return body;
    });
  });
  try {
    f.item('First');
    let reads = 0;
    const read = f.catalog.readBrowse.bind(f.catalog);
    f.catalog.readBrowse = async (input) => {
      reads++;
      const page = await read(input);
      const row = page.items[0];
      if (row?.entityType === 'item') row.item.title = 'x'.repeat(13 * 1024 * 1024);
      return page;
    };
    const url = `/api/v1/browse/snapshot?indexed=true&libraryId=${f.library.id}`;
    const headers = { ...f.auth, 'accept-encoding': 'br' };
    const older = f.app
      .inject({ url, headers: { ...headers, 'x-hold-compressed': 'yes' } })
      .then((response) => response);
    await Promise.race([waiting, older.then(() => assert.fail('Older response was not held'))]);
    f.item('Second');
    const newer = await f.app.inject({ url, headers });
    release();
    assert.notEqual((await older).headers.etag, newer.headers.etag);
    const repeat = await f.app.inject({ url, headers });
    assert.equal(repeat.statusCode, 200);
    assert.deepEqual(repeat.rawPayload, newer.rawPayload);
    assert.equal(reads, 2);
  } finally {
    release();
    await f.dispose();
  }
});

test('device usage timestamps preserve indexed snapshots while catalog writes invalidate them', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    const { issueToken } = await import('@ecs/auth');
    const token = issueToken();
    f.catalog.createDeviceToken({
      userId: f.owner.id,
      name: 'TV',
      tokenHash: token.hash,
      scopes: ['read'],
      expiresAt: null,
    });
    const stamp = f.catalog.browseStamp();
    assert.ok(f.catalog.authenticate(token.hash));
    assert.equal(f.catalog.browseStamp(), stamp);
    f.item('Changed');
    assert.notEqual(f.catalog.browseStamp(), stamp);
  } finally {
    await f.dispose();
  }
});

test('file-backed browse runs off the HTTP thread and observes committed changes', async () => {
  const f = await libraryFixture({ localTrust: false });
  try {
    f.item('First');
    f.catalog.browseLibrary = () => {
      throw new Error('Blocking SQLite browse on the HTTP thread');
    };
    const url = '/api/v1/browse/snapshot?indexed=true&libraryId=' + f.library.id;
    const first = await f.app.inject({ url, headers: f.auth });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().itemCount, 1);
    f.item('Second');
    const [snapshot, page] = await Promise.all([
      f.app.inject({ url, headers: f.auth }),
      f.app.inject({
        url: '/api/v1/browse?category=games&limit=1&libraryId=' + f.library.id,
        headers: f.auth,
      }),
      assert.rejects(
        f.catalog.readBrowse({
          actor: f.actor,
          category: 'games',
          libraryId: f.library.id,
          limit: 1,
          sort: 'name_asc',
          position: { entityType: 'item', id: 'absent' },
        }),
        { name: 'DomainError', status: 400, code: 'invalid-cursor' },
      ),
    ]);
    assert.equal(snapshot.json().itemCount, 2);
    assert.equal(page.json().items.length, 1);
    assert.deepEqual(snapshot.json().systemCounts, page.json().systemCounts);
  } finally {
    await f.dispose();
  }
});
