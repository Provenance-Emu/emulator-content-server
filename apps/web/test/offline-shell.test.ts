import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8');
const origin = 'https://library.test';

interface Fake {
  cache: Map<string, Response>;
  online: boolean;
  fetched: string[];
  dispatch(type: string, request?: object): Promise<Response | undefined>;
}

function worker(pages: Record<string, string>): Fake {
  const cache = new Map<string, Response>();
  const listeners = new Map<string, (event: unknown) => void>();
  const fake: Fake = {
    cache,
    online: true,
    fetched: [],
    async dispatch(type, request) {
      let answer: Promise<Response> | undefined;
      const waits: Promise<unknown>[] = [];
      listeners.get(type)?.({
        request,
        respondWith: (value: Promise<Response>) => {
          answer = value;
        },
        waitUntil: (value: Promise<unknown>) => waits.push(value),
      });
      await Promise.all(waits);
      return answer;
    },
  };
  const store = {
    match: async (key: string) => cache.get(key)?.clone(),
    put: async (key: string, response: Response) => void cache.set(key, response),
    keys: async () => [...cache.keys()],
    delete: async (key: string) => cache.delete(key),
  };
  vm.runInNewContext(source, {
    URL,
    Promise,
    Math,
    caches: {
      open: async () => store,
      keys: async () => ['ecs-shell-v1'],
      delete: async () => true,
    },
    fetch: async (input: string | { url: string }) => {
      const url = typeof input === 'string' ? input : input.url;
      fake.fetched.push(url);
      if (!fake.online) throw new TypeError('offline');
      const body = pages[new URL(url).pathname];
      return new Response(body ?? 'missing', { status: body === undefined ? 404 : 200 });
    },
    self: {
      registration: { scope: `${origin}/ui/` },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
  });
  return fake;
}

const get = (path: string, mode = 'cors') => ({ method: 'GET', url: origin + path, mode });
const pages = {
  '/ui/':
    '<link rel="manifest" href="/ui/manifest.webmanifest"><script src="/ui/assets/index-AbCd1234.js"></script><a href="https://elsewhere.test/x">x</a>',
  '/ui/assets/index-AbCd1234.js': 'app',
  '/ui/manifest.webmanifest': '{}',
};

test('installing keeps the page and the files it names, and nothing from elsewhere', async () => {
  const fake = worker(pages);
  await fake.dispatch('install');
  assert.deepEqual([...fake.cache.keys()].sort(), [
    `${origin}/ui/`,
    `${origin}/ui/assets/index-AbCd1234.js`,
    `${origin}/ui/manifest.webmanifest`,
  ]);
  assert.ok(!fake.fetched.some((url) => url.includes('elsewhere')));
});

test('the page opens from the stored copy only when the server cannot be reached', async () => {
  const fake = worker(pages);
  await fake.dispatch('install');
  pages['/ui/'] = 'newer page';
  const online = await fake.dispatch('fetch', get('/ui/?settings=browser', 'navigate'));
  assert.equal(await online?.text(), 'newer page');

  fake.online = false;
  const offline = await fake.dispatch('fetch', get('/ui/?library=abc', 'navigate'));
  assert.equal(await offline?.text(), 'newer page');
  const script = await fake.dispatch('fetch', get('/ui/assets/index-AbCd1234.js'));
  assert.equal(await script?.text(), 'app');
  // A file that was never stored still fails, so the page reports the outage itself.
  await assert.rejects(async () => fake.dispatch('fetch', get('/ui/assets/other-ZyXw9876.js')));
});

test('the API, the player, uploads and other sites are never answered or stored', async () => {
  const fake = worker(pages);
  for (const request of [
    get('/api/v1/session'),
    get('/play/', 'navigate'),
    get('/ui/play/index.html', 'navigate'),
    get('/ui/sw.js'),
    { method: 'POST', url: `${origin}/ui/`, mode: 'cors' },
    { method: 'GET', url: 'https://elsewhere.test/ui/', mode: 'cors' },
  ])
    assert.equal(await fake.dispatch('fetch', request), undefined, JSON.stringify(request));
  assert.equal(fake.cache.size, 0);
});

test('an error page from the server is passed on and does not replace the stored page', async () => {
  const fake = worker(pages);
  await fake.dispatch('install');
  const before = await fake.cache.get(`${origin}/ui/`)?.clone().text();
  delete (pages as Record<string, string>)['/ui/'];
  const response = await fake.dispatch('fetch', get('/ui/', 'navigate'));
  assert.equal(response?.status, 404);
  assert.equal(await fake.cache.get(`${origin}/ui/`)?.clone().text(), before);
});
