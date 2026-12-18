import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { libraryFixture } from './library-fixture.js';

test('a dropped game download continues from where it stopped', async () => {
  const f = await libraryFixture();
  try {
    const path = join(f.base, 'roms');
    await mkdir(path);
    const file = join(path, 'Generated.iso');
    const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
    await writeFile(file, bytes);
    const past = new Date(Date.now() - 60_000);
    await utimes(file, past, past);
    const root = f.catalog.createContentRoot({
      path,
      label: 'roms',
      libraryId: f.library.id,
      actorId: f.owner.id,
    });
    await f.app.inject({ method: 'POST', url: `/api/v1/roots/${root.id}/scan`, headers: f.auth });
    const source = f.catalog.listSources(root.id)[0];
    assert.ok(source);
    const url = `/api/v1/sources/${source.id}/content`;

    const full = await f.app.inject({ url, headers: f.auth });
    assert.equal(full.statusCode, 200);
    const etag = String(full.headers.etag);
    assert.match(etag, /^"/, 'a settled file has a strong tag, which If-Range needs');

    const rest = await f.app.inject({
      url,
      headers: { ...f.auth, range: 'bytes=1000-', 'if-range': etag },
    });
    assert.equal(rest.statusCode, 206);
    assert.equal(rest.headers['content-range'], 'bytes 1000-4095/4096');
    assert.deepEqual(rest.rawPayload, bytes.subarray(1000));

    // The same tag after the disk is mounted again: nothing that names the bytes moved.
    const again = await f.app.inject({ method: 'HEAD', url, headers: f.auth });
    assert.equal(again.headers.etag, etag);

    // New bytes of the same size: the old tag no longer matches, so the whole file comes back.
    await writeFile(file, Buffer.alloc(4096, 9));
    await utimes(file, new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));
    const changed = await f.app.inject({
      url,
      headers: { ...f.auth, range: 'bytes=1000-', 'if-range': etag },
    });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.rawPayload.length, 4096);
    assert.notEqual(changed.headers.etag, etag);

    // A file written a moment ago may still be growing: it never resumes.
    await writeFile(file, bytes);
    const fresh = await f.app.inject({ method: 'HEAD', url, headers: f.auth });
    const weak = String(fresh.headers.etag);
    assert.match(weak, /^W\//);
    const unsafe = await f.app.inject({
      url,
      headers: { ...f.auth, range: 'bytes=1000-', 'if-range': weak },
    });
    assert.equal(unsafe.statusCode, 200);
  } finally {
    await f.dispose();
  }
});
