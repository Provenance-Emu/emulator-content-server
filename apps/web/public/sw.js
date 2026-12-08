// Keeps a copy of the interface's own files so an installed copy still opens when the
// server cannot be reached, and can say so. It stores only the public page, scripts,
// styles and icons under this folder: never an API answer, a game, a cover, or the player.
const CACHE = 'ecs-shell-v1';
const LIMIT = 200;
const scope = new URL(self.registration.scope);
const shell = scope.href;

/** Which of this folder's files a request is for, or null when it is not ours to answer. */
function kind(request) {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return null;
  const path = url.pathname.slice(scope.pathname.length);
  if (path.startsWith('play/') || path === 'sw.js') return null;
  if (request.mode === 'navigate') return 'page';
  // The build names these after their content, so a stored copy is never out of date.
  if (/^assets\/[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9.]+$/.test(path)) return 'asset';
  return 'file';
}

async function store(key, response) {
  if (response.status !== 200) return;
  const cache = await caches.open(CACHE);
  await cache.put(key, response);
  const keys = await cache.keys();
  // Oldest first. Builds replace each other; do not keep every one for ever.
  for (const old of keys.slice(0, Math.max(0, keys.length - LIMIT))) await cache.delete(old);
}

async function stored(key) {
  return (await caches.open(CACHE)).match(key);
}

async function precache() {
  const response = await fetch(shell, { cache: 'no-store' });
  if (!response.ok) return;
  const html = await response.clone().text();
  await store(shell, response);
  const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => new URL(match[1], shell).href)
    .filter((url) => kind({ method: 'GET', url, mode: 'cors' }));
  await Promise.all(
    files.map(async (url) => {
      try {
        await store(url, await fetch(url));
      } catch {
        // It is fetched again the first time the page asks for it.
      }
    }),
  );
}

async function page(request) {
  try {
    // Any answer from the server, even an error, is newer than a stored page.
    const response = await fetch(request);
    if (response.ok) await store(shell, response.clone());
    return response;
  } catch (error) {
    const copy = await stored(shell);
    if (copy) return copy;
    throw error;
  }
}

async function asset(request) {
  const copy = await stored(request.url);
  if (copy) return copy;
  const response = await fetch(request);
  await store(request.url, response.clone());
  return response;
}

async function file(request) {
  try {
    const response = await fetch(request);
    await store(request.url, response.clone());
    return response;
  } catch (error) {
    const copy = await stored(request.url);
    if (copy) return copy;
    throw error;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precache()
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith('ecs-shell-') && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const answer = { page, asset, file }[kind(event.request)];
  if (answer) event.respondWith(answer(event.request));
});
