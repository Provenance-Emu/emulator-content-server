// Brings controller skins you pick from https://emuskins.com into one library item, so
// every device on the home network can fetch them from your own server.
//
// settings.json chooses what comes in: `systems` (the short names the site uses, such as
// "gba" or "n64"), `authors`, words to `search` for, and a `limit`. Nothing is imported
// until at least one of systems, authors or search is set: the catalog holds thousands of
// skins made by many people, and this is for the ones you want, not a mirror.
//
// Each skin keeps its author in its folder name, and CREDITS.txt lists every skin with
// its author and its EmuSkins page. Skins belong to their authors.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const CATALOGS = [
  'https://emuskins.com/catalog.min.json',
  'https://raw.githubusercontent.com/Provenance-Emu/skins/main/catalog.json',
];
/** Where a skin file may be fetched from: the hosts the catalog's own entries use. */
const DOWNLOAD_HOSTS = new Set([
  'emuskins.com',
  'deltastyles.com',
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_SKINS = 200;
const MAX_SKIN_BYTES = 64 * 1024 * 1024;

const word = (text) =>
  String(text)
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N} ._()-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80);

export function readSettings(value) {
  const list = (input) =>
    Array.isArray(input)
      ? input.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim().toLowerCase())
      : [];
  const settings = {
    systems: list(value?.systems),
    authors: list(value?.authors),
    search: typeof value?.search === 'string' ? value.search.trim().toLowerCase() : '',
    limit: Number.isSafeInteger(value?.limit) ? Math.min(Math.max(value.limit, 1), MAX_SKINS) : 25,
  };
  if (!settings.systems.length && !settings.authors.length && !settings.search)
    throw new Error('Choose systems, authors or search words in settings.json first');
  return settings;
}

/** The skins in a catalog that the settings ask for, in catalog order, without duplicates. */
export function chooseSkins(catalogText, settings) {
  const catalog = JSON.parse(catalogText);
  if (!catalog || !Array.isArray(catalog.skins)) throw new Error('The skin catalog is not valid');
  const chosen = [];
  const paths = new Set();
  for (const skin of catalog.skins) {
    if (chosen.length >= settings.limit) break;
    if (!skin || typeof skin.id !== 'string' || typeof skin.name !== 'string') continue;
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(skin.id) || typeof skin.downloadURL !== 'string') continue;
    const systems = Array.isArray(skin.systems)
      ? skin.systems.filter((system) => typeof system === 'string').map((system) => system.toLowerCase())
      : [];
    const author = typeof skin.author === 'string' && skin.author.trim() ? skin.author.trim() : 'Unknown author';
    if (settings.systems.length && !systems.some((system) => settings.systems.includes(system))) continue;
    if (settings.authors.length && !settings.authors.includes(author.toLowerCase())) continue;
    if (settings.search) {
      const haystack = `${skin.name} ${author} ${systems.join(' ')}`.toLowerCase();
      if (!settings.search.split(/\s+/).every((term) => haystack.includes(term))) continue;
    }
    let download;
    try {
      download = new URL(skin.downloadURL);
    } catch {
      continue;
    }
    if (download.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(download.hostname)) continue;
    const extension = /\.(deltaskin|manicskin)$/i.exec(download.pathname)?.[1]?.toLowerCase();
    if (!extension) continue;
    const system = word(systems[0] ?? 'other') || 'other';
    const name = word(skin.name) || skin.id;
    const relativePath = `${system}/${word(author) || 'Unknown author'}/${name} (${skin.id.slice(0, 8)}).${extension}`;
    if (paths.has(relativePath)) continue;
    paths.add(relativePath);
    chosen.push({
      id: skin.id,
      name: skin.name.slice(0, 160),
      author,
      relativePath,
      locator: download.href,
      page: `https://emuskins.com/s/${skin.id}.html`,
    });
  }
  return chosen;
}

export function credits(skins) {
  return new TextEncoder().encode(
    [
      'Controller skins from https://emuskins.com. Each skin belongs to its author.',
      '',
      ...skins.map((skin) => `${skin.relativePath}\n  ${skin.name} by ${skin.author}\n  ${skin.page}`),
      '',
    ].join('\n'),
  );
}

export async function createConnector({ plugin, fetch }) {
  const settings = readSettings(
    JSON.parse(await readFile(join(plugin.directory, 'settings.json'), 'utf8')),
  );
  let chosen;
  /** Follows a download's redirects by hand, and only to hosts skins are published on. */
  async function get(href, headers) {
    let url = new URL(href);
    for (let hop = 0; hop < 5; hop += 1) {
      if (url.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(url.hostname))
        throw new Error('A skin pointed somewhere unexpected');
      const response = await fetch(url.href, { method: 'GET', headers });
      if (response.status < 300 || response.status >= 400) return response;
      const next = response.headers.location;
      if (!next) return response;
      url = new URL(next, url);
    }
    throw new Error('A skin redirected too many times');
  }
  const files = new Map();
  async function skins() {
    if (chosen) return chosen;
    let failure = new Error('The skin catalog could not be read');
    for (const url of CATALOGS) {
      try {
        const response = await get(url, { accept: 'application/json' });
        if (response.status !== 200) throw new Error(`The skin catalog answered ${response.status}`);
        chosen = chooseSkins(Buffer.from(response.body).toString('utf8'), settings);
        return chosen;
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }
  /** A skin is small, and the hosts do not all support ranges, so it is fetched once whole. */
  async function bytes(locator) {
    let body = files.get(locator);
    if (!body) {
      const response = await get(locator, {});
      if (response.status !== 200) throw new Error(`A skin answered ${response.status}`);
      if (response.body.length > MAX_SKIN_BYTES) throw new Error('A skin is too large');
      body = response.body;
      files.set(locator, body);
    }
    return body;
  }
  return {
    id: plugin.manifest.id,
    scheme: 'custom',
    writable: false,
    async list() {
      const listed = [];
      const kept = [];
      for (const skin of await skins()) {
        let body;
        try {
          body = await bytes(skin.locator);
        } catch {
          continue; // A skin whose file has gone is left out rather than failing the rest.
        }
        kept.push(skin);
        listed.push({ relativePath: skin.relativePath, locator: skin.locator, size: body.length, sha256: null, kind: 'system_file' });
      }
      const text = credits(kept);
      files.set('credits', text);
      listed.push({ relativePath: 'CREDITS.txt', locator: 'credits', size: text.length, sha256: null, kind: 'system_file' });
      return listed;
    },
    async read(object, start, endInclusive) {
      const body = object.locator === 'credits' ? files.get('credits') : await bytes(object.locator);
      if (!body) throw new Error('List the skins before reading them');
      return body.subarray(start, endInclusive + 1);
    },
  };
}
