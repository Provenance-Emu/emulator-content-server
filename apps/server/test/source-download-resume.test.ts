import assert from 'node:assert/strict';
import { type EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, open, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { type OpenedFile, sendRange } from '../src/content.js';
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
    let prepared: { handle: OpenedFile; size: number } | undefined;
    const prepare = async () => {
      await writeFile(file, original);
      const handle = await open(file, 'r');
      // A FileHandle emits 'close', though its type does not say it is an emitter.
      closed.push(once(handle as unknown as EventEmitter, 'close'));
      const info = await handle.stat({ bigint: true });
      // Another program swaps in a different file of the same size after the open.
      const swap = join(base, 'swap.iso');
      await writeFile(swap, Buffer.alloc(4096, 9));
      await rename(swap, file);
      prepared = {
        handle: { file: handle, size: info.size, mtimeNs: info.mtimeNs },
        size: Number(info.size),
      };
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

test('a file edited in place while it is sent breaks the transfer instead of mixing bytes', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ecs-resume-'));
  const app = Fastify();
  const closed: Promise<unknown>[] = [];
  try {
    const file = join(base, 'Generated.iso');
    // Several read chunks, so the edit can land between two of them.
    const size = 3 * 1024 * 1024 + 123;
    const original = Buffer.from(Array.from({ length: size }, (_, i) => i % 251));
    const edited = Buffer.alloc(size, 7);
    const past = new Date(Date.now() - 60_000);
    let prepared: OpenedFile | undefined;
    // As in the test above, files are prepared before each request, never in the route handler.
    // editBeforeRead names the read of the body before which another program rewrites the file
    // in place, keeping its inode and size; 0 means no edit.
    const prepare = async (editBeforeRead: number) => {
      await writeFile(file, original);
      await utimes(file, past, past);
      const handle = await open(file, 'r');
      closed.push(once(handle as unknown as EventEmitter, 'close'));
      const info = await handle.stat({ bigint: true });
      type Call = (...args: unknown[]) => Promise<unknown>;
      const patched = handle as unknown as { read: Call; stat: Call };
      const read = patched.read.bind(handle);
      const stat = patched.stat.bind(handle);
      // The body is read through read and checked through stat. The edit waits for the chunks
      // before it to be checked, so they are sent before the edited chunk is read.
      let checks = 0;
      let reads = 0;
      let checked = () => {};
      const earlierChecked = new Promise<void>((resolve) => {
        checked = resolve;
        if (editBeforeRead <= 1) resolve();
      });
      patched.stat = async (...args) => {
        const result = await stat(...args);
        checks += 1;
        if (checks === editBeforeRead - 1) checked();
        return result;
      };
      patched.read = async (...args) => {
        reads += 1;
        if (reads === editBeforeRead) {
          await earlierChecked;
          await writeFile(file, edited);
        }
        return read(...args);
      };
      prepared = { file: handle, size: info.size, mtimeNs: info.mtimeNs };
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
          size: Number(current.size),
          etag: '"opened"',
          handle: current,
        });
      },
    });
    const ranged = () =>
      app.inject({ url: '/content', headers: { range: 'bytes=1000-', 'if-range': '"opened"' } });
    const expected = original.subarray(1000);

    // Edited after the tag was made but before the first read: an error, not a part of the file,
    // and without the old tag a client could resume from.
    await prepare(1);
    const before = await ranged();
    assert.equal(before.statusCode, 500);
    assert.equal(before.headers.etag, undefined);
    assert.equal(before.headers['content-range'], undefined);
    assert.equal(before.rawPayload.includes(original.subarray(1000, 1100)), false);
    assert.equal(before.rawPayload.includes(edited.subarray(0, 100)), false);

    // Edited during the transfer: a real client sees the connection drop before the end, and
    // every byte it got is the old file's.
    await prepare(2);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const during = await new Promise<{ status?: number; complete: boolean; body: Buffer }>(
      (resolve, reject) => {
        const chunks: Buffer[] = [];
        const request = get(
          `${address}/content`,
          { headers: { range: 'bytes=1000-', 'if-range': '"opened"' } },
          (response) => {
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('error', () => {});
            response.on('close', () =>
              resolve({
                status: response.statusCode,
                complete: response.complete,
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        request.on('error', reject);
      },
    );
    assert.equal(during.status, 206);
    assert.equal(during.complete, false, 'the transfer does not complete');
    assert.ok(during.body.length > 0, 'the edit landed mid-transfer');
    assert.ok(during.body.length < expected.length);
    assert.deepEqual(during.body, expected.subarray(0, during.body.length));

    // Unchanged, the same range is sent whole.
    await prepare(0);
    const whole = await ranged();
    assert.ok(whole);
    assert.equal(whole.statusCode, 206);
    assert.deepEqual(whole.rawPayload, expected);

    assert.equal(closed.length, 3);
    await Promise.all(closed);
  } finally {
    await app.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('a download whose client goes away closes its file', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ecs-resume-'));
  const app = Fastify();
  try {
    const file = join(base, 'Generated.iso');
    // Far more than the socket and stream buffers hold, so the read waits on backpressure.
    const size = 16 * 1024 * 1024;
    await writeFile(file, Buffer.alloc(size, 5));
    const past = new Date(Date.now() - 60_000);
    await utimes(file, past, past);
    // As in the tests above, the file is opened before the request, never in the route handler.
    const handle = await open(file, 'r');
    const closed = once(handle as unknown as EventEmitter, 'close');
    const info = await handle.stat({ bigint: true });
    let prepared: OpenedFile | undefined = { file: handle, size: info.size, mtimeNs: info.mtimeNs };
    app.get('/content', async (request, reply) => {
      const current = prepared;
      prepared = undefined;
      assert.ok(current);
      return sendRange(request, reply, {
        path: file,
        offset: 0,
        size: Number(current.size),
        etag: '"opened"',
        handle: current,
      });
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });

    // The client takes the first bytes, stops reading and hangs up.
    const received = await new Promise<number>((resolve, reject) => {
      const request = get(`${address}/content`, (response) => {
        response.once('data', (chunk: Buffer) => {
          response.pause();
          request.destroy();
          resolve(chunk.length);
        });
      });
      request.on('error', (error) => {
        if (!request.destroyed) reject(error);
      });
    });
    assert.ok(received > 0 && received < size);

    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the file was left open')), 2_000);
    });
    try {
      await Promise.race([closed, late]);
    } finally {
      clearTimeout(timer);
    }
    assert.equal(handle.fd, -1);
  } finally {
    await app.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('a download whose file cannot be read or checked answers an error without its tag or range', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ecs-resume-'));
  const app = Fastify();
  try {
    const file = join(base, 'Unreadable.iso');
    await writeFile(file, Buffer.alloc(4096, 3));
    let prepared: OpenedFile | undefined;
    // Files are prepared before each request, never in the route handler. fail names the call
    // on the open file that fails: the read of the body, or the check after it.
    const prepare = async (fail: 'read' | 'stat') => {
      const handle = await open(file, 'r');
      const info = await handle.stat({ bigint: true });
      const patched = handle as unknown as Record<string, unknown>;
      patched[fail] = async () => {
        throw new Error(`${fail} failed`);
      };
      prepared = { file: handle, size: info.size, mtimeNs: info.mtimeNs };
    };
    app.get('/content', async (request, reply) => {
      const current = prepared;
      prepared = undefined;
      assert.ok(current);
      return sendRange(request, reply, {
        path: file,
        offset: 0,
        size: Number(current.size),
        etag: '"opened"',
        handle: current,
      });
    });
    for (const fail of ['read', 'stat'] as const) {
      await prepare(fail);
      const answer = await app.inject({
        url: '/content',
        headers: { range: 'bytes=100-', 'if-range': '"opened"' },
      });
      assert.equal(answer.statusCode, 500, fail);
      assert.equal(answer.headers.etag, undefined, fail);
      assert.equal(answer.headers['content-range'], undefined, fail);
      assert.match(String(answer.headers['content-type']), /json/, fail);
      assert.equal(Number(answer.headers['content-length']), answer.rawPayload.length, fail);
    }
  } finally {
    await app.close();
    await rm(base, { recursive: true, force: true });
  }
});
