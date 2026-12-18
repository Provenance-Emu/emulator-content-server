import assert from 'node:assert/strict';
import { type EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, open, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { sendRange } from '../src/content.js';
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

test('a download is read from the file it was validated against, even if the path is replaced', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ecs-resume-'));
  const app = Fastify();
  const closed: Promise<unknown>[] = [];
  try {
    const file = join(base, 'Generated.iso');
    const original = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
    await writeFile(file, original);
    // The test opens the file and swaps the path before each request, so the
    // handler itself touches no files: it serves the handle it is given.
    let prepared: { handle: Awaited<ReturnType<typeof open>>; size: number } | undefined;
    const prepare = async () => {
      await writeFile(file, original);
      const handle = await open(file, 'r');
      // A FileHandle emits 'close', though its type does not say it is an emitter.
      closed.push(once(handle as unknown as EventEmitter, 'close'));
      const info = await handle.stat();
      // Another program swaps in a different file of the same size after the open.
      const swap = join(base, 'swap.iso');
      await writeFile(swap, Buffer.alloc(4096, 9));
      await rename(swap, file);
      prepared = { handle, size: info.size };
    };
    app.route({
      method: ['GET', 'HEAD'],
      url: '/content',
      handler: async (request, reply) => {
        const current = prepared;
        prepared = undefined;
        assert.ok(current);
        return sendRange(request, reply, {
          path: file,
          offset: 0,
          size: current.size,
          etag: '"opened"',
          handle: current.handle,
        });
      },
    });
    await prepare();
    const resumed = await app.inject({
      url: '/content',
      headers: { range: 'bytes=1000-', 'if-range': '"opened"' },
    });
    assert.equal(resumed.statusCode, 206);
    assert.deepEqual(resumed.rawPayload, original.subarray(1000));
    await prepare();
    const whole = await app.inject({ url: '/content' });
    assert.deepEqual(whole.rawPayload, original);

    // Answers without a body close the file too.
    await prepare();
    assert.equal((await app.inject({ method: 'HEAD', url: '/content' })).statusCode, 200);
    await prepare();
    const beyond = await app.inject({ url: '/content', headers: { range: 'bytes=9000-' } });
    assert.equal(beyond.statusCode, 416);
    await prepare();
    const many = await app.inject({ url: '/content', headers: { range: 'bytes=0-1,4-5' } });
    assert.equal(many.statusCode >= 400, true);
    assert.equal(closed.length, 5);
    await Promise.all(closed);
  } finally {
    await app.close();
    await rm(base, { recursive: true, force: true });
  }
});
