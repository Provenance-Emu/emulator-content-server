import assert from 'node:assert/strict';
import test from 'node:test';
import { libraryFixture } from './library-fixture.js';

test('change stream wakes after an edit, resumes and stops after logout', async () => {
  const f = await libraryFixture({ localTrust: false });
  const stop = new AbortController();
  try {
    const origin = await f.app.listen({ host: '127.0.0.1', port: 0 });
    const url = origin + '/api/v1/changes/stream';
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
    assert.equal((await fetch(url, { signal })).status, 401);
    const open = async (cursor: string) => {
      const response = await fetch(url + '?cursor=' + cursor, { headers: f.auth, signal });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /ndjson/);
      assert.ok(response.body);
      const reader = response.body.getReader();
      let buffer = '';
      return {
        reader,
        async page() {
          while (!buffer.includes('\n')) {
            const chunk = await reader.read();
            if (chunk.done) return null;
            buffer += new TextDecoder().decode(chunk.value);
          }
          const end = buffer.indexOf('\n');
          const row = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          return row;
        },
      };
    };
    const game = f.item('Before');
    const first = await open('now');
    const baseline = await first.page();
    assert.deepEqual(baseline.changes, []);
    const edited = await f.app.inject({
      method: 'PATCH',
      url: '/api/v1/items/' + game.id,
      headers: { ...f.auth, 'if-match': '"rev-1"' },
      payload: { title: 'Edited' },
    });
    assert.equal(edited.statusCode, 200);
    const page = await first.page();
    assert.equal(page.changes[0].entityId, game.id);
    await first.reader.cancel();
    const next = f.item('While offline');
    const second = await open(page.nextCursor);
    await second.page();
    assert.equal((await second.page()).changes[0].entityId, next.id);
    const logout = await f.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: f.auth,
    });
    assert.ok(logout.statusCode < 300);
    f.item('Private');
    assert.equal(await second.page(), null);
  } finally {
    stop.abort();
    f.app.server.closeAllConnections();
    await f.dispose();
  }
});
