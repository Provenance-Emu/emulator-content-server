import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type CloudFetch,
  type CloudResponse,
  loadPlugin,
  openConnector,
  type RemoteObject,
} from '../src/index.js';

const examples = fileURLToPath(new URL('../../../../examples/plugins', import.meta.url));
const example = (name: string) => loadPlugin(join(examples, name));

function response(
  status: number,
  body: string | Uint8Array,
  headers: Record<string, string> = {},
): CloudResponse {
  return {
    status,
    headers,
    body: typeof body === 'string' ? new Uint8Array(Buffer.from(body)) : body,
  };
}

const entry = (href: string, inner: string) =>
  `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${inner}</D:prop></D:propstat></D:response>`;
const folder = (href: string) => entry(href, '<D:resourcetype><D:collection/></D:resourcetype>');
const file = (href: string, size: number) =>
  entry(href, `<D:resourcetype/><D:getcontentlength>${size}</D:getcontentlength>`);
const multistatus = (...entries: string[]) =>
  `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${entries.join('')}</D:multistatus>`;

test('the WebDAV example walks its folder, signs in, and stays inside it', async () => {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const fetch: CloudFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    if (init.method === 'PROPFIND' && url === 'https://nas.example.invalid/dav/games/')
      return response(
        207,
        multistatus(
          folder('/dav/games/'),
          folder('/dav/games/GBA'),
          file('/dav/games/Pong%20%26%20Co.bin', 4),
          file('/dav/elsewhere/secret.bin', 9),
          file('https://other.example.invalid/dav/games/x.bin', 9),
          file('/dav/games/../../etc/passwd', 9),
        ),
      );
    if (init.method === 'PROPFIND' && url === 'https://nas.example.invalid/dav/games/GBA/')
      return response(207, multistatus(folder('/dav/games/GBA/'), file('/dav/games/GBA/a.sav', 2)));
    if (init.method === 'GET') return response(206, new Uint8Array([1, 2]));
    return response(404, '');
  };
  const connector = await openConnector(await example('import-webdav'), {
    fetch,
    secrets: { accessKeyId: 'owner', secretAccessKey: 'generated-test-value' },
  });
  const listed = await connector.list();
  assert.deepEqual(
    listed.map((object) => [object.relativePath, object.size]),
    [
      ['GBA/a.sav', 2],
      ['Pong & Co.bin', 4],
    ],
  );
  assert.equal(connector.writable, false);
  const expected = `Basic ${Buffer.from('owner:generated-test-value').toString('base64')}`;
  assert.equal(
    calls.every((call) => call.headers.authorization === expected),
    true,
  );
  assert.equal(calls.filter((call) => call.method === 'PROPFIND').length, 2);
  const first = listed[0] as RemoteObject;
  assert.deepEqual([...(await connector.read(first, 0, 1))], [1, 2]);
  assert.equal(calls.at(-1)?.headers.range, 'bytes=0-1');
  await assert.rejects(
    connector.read({ ...first, locator: 'https://other.example.invalid/dav/games/a' }, 0, 1),
    /outside the folder/,
  );
});

test('the web folder example follows only links that go deeper', async () => {
  const seen: string[] = [];
  const fetch: CloudFetch = async (url, init) => {
    seen.push(`${init.method} ${url}`);
    const root = 'https://files.example.invalid/homebrew/';
    if (init.method === 'GET' && url === root)
      return response(
        200,
        `<a href="../">Parent</a><a href="?C=N;O=D">Name</a><a href="nes/">nes/</a>
         <a href="demo%20one.nes">demo one.nes</a><a href="https://other.example.invalid/x.nes">x</a>
         <a href="/private/keys.bin">keys</a><a href="gone.nes">gone</a>`,
      );
    if (init.method === 'GET' && url === `${root}nes/`)
      return response(200, `<a href='two.nes'>two</a><a href="/homebrew/">up</a>`);
    if (init.method === 'HEAD' && url.endsWith('gone.nes')) return response(404, '');
    if (init.method === 'HEAD') return response(200, '', { 'content-length': '3' });
    if (init.method === 'GET') return response(200, new Uint8Array([7, 8, 9]));
    return response(404, '');
  };
  const connector = await openConnector(await example('import-web-folder'), { fetch });
  const listed = await connector.list();
  assert.deepEqual(
    listed.map((object) => [object.relativePath, object.size]),
    [
      ['demo one.nes', 3],
      ['nes/two.nes', 3],
    ],
  );
  assert.equal(
    seen.some((line) => line.includes('other.example') || line.includes('/private/')),
    false,
  );
  // A server that ignores the range sends everything; only the asked bytes come back.
  assert.deepEqual([...(await connector.read(listed[0] as RemoteObject, 1, 2))], [8, 9]);
});

test('the EmuSkins example brings in only what was chosen, with credit', async () => {
  const catalog = JSON.stringify({
    skins: [
      {
        id: 'aaaaaaaa1111',
        name: 'Clear: Purple/../',
        author: 'Mira',
        systems: ['gba'],
        downloadURL: 'https://deltastyles.com/files/clear.deltaskin',
      },
      {
        id: 'bbbbbbbb2222',
        name: 'Wrong system',
        author: 'Mira',
        systems: ['n64'],
        downloadURL: 'https://deltastyles.com/files/n64.deltaskin',
      },
      {
        id: 'cccccccc3333',
        name: 'Elsewhere',
        author: 'Sam',
        systems: ['gba'],
        downloadURL: 'https://files.example.invalid/skin.deltaskin',
      },
      {
        id: 'dddddddd4444',
        name: 'Moved',
        author: 'Sam',
        systems: ['GBA'],
        downloadURL: 'https://github.com/someone/skins/releases/download/v1/moved.manicskin',
      },
      {
        id: 'eeeeeeee5555',
        name: 'Gone',
        author: 'Sam',
        systems: ['gba'],
        downloadURL: 'https://deltastyles.com/files/gone.deltaskin',
      },
    ],
  });
  const seen: string[] = [];
  const fetch: CloudFetch = async (url) => {
    seen.push(url);
    if (url === 'https://emuskins.com/catalog.min.json') return response(200, catalog);
    if (url.endsWith('clear.deltaskin')) return response(200, new Uint8Array([1, 2, 3]));
    if (url.endsWith('moved.manicskin'))
      return response(302, '', {
        location: 'https://release-assets.githubusercontent.com/moved',
      });
    if (url === 'https://release-assets.githubusercontent.com/moved')
      return response(200, new Uint8Array([4, 5]));
    return response(404, '');
  };
  const connector = await openConnector(await example('emuskins'), { fetch });
  const listed = await connector.list();
  assert.deepEqual(
    listed.map((object) => [object.relativePath, object.size, object.kind]),
    [
      ['gba/Mira/Clear Purple.. (aaaaaaaa).deltaskin', 3, 'system_file'],
      ['gba/Sam/Moved (dddddddd).manicskin', 2, 'system_file'],
      ['CREDITS.txt', listed.at(-1)?.size, 'system_file'],
    ],
  );
  assert.equal(
    seen.some((url) => url.includes('files.example.invalid')),
    false,
  );
  assert.deepEqual([...(await connector.read(listed[1] as RemoteObject, 0, 1))], [4, 5]);
  const credits = Buffer.from(
    await connector.read(listed[2] as RemoteObject, 0, (listed[2] as RemoteObject).size - 1),
  ).toString('utf8');
  assert.match(credits, /Moved by Sam/);
  assert.match(credits, /https:\/\/emuskins\.com\/s\/aaaaaaaa1111\.html/);
  assert.doesNotMatch(credits, /Gone|Elsewhere|Wrong system/);
});
