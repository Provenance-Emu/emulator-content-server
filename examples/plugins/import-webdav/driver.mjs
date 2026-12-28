// Brings games in from a WebDAV folder: a NAS, Nextcloud, or any server that speaks it.
// Copy this directory, put the folder's address in settings.json, and, if it needs a
// sign-in, put { "accessKeyId": "<name>", "secretAccessKey": "<password>" } or
// { "accessToken": "<token>" } in secrets.json with mode 0600.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_FOLDERS = 2000;
const MAX_FILES = 100_000;

/** The folder to read. Only https is accepted, so a sign-in never crosses the network in clear. */
export function folderUrl(settings) {
  const url = new URL(String(settings?.url ?? ''));
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('settings.json url must be a plain https address');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export function authorization(secrets = {}) {
  if (secrets.accessToken) return { authorization: `Bearer ${secrets.accessToken}` };
  if (secrets.accessKeyId && secrets.secretAccessKey)
    return {
      authorization: `Basic ${Buffer.from(`${secrets.accessKeyId}:${secrets.secretAccessKey}`).toString('base64')}`,
    };
  return {};
}

const tag = (name) => new RegExp(`<(?:[A-Za-z0-9_-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${name}>`, 'i');
const unescape = (text) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');

/**
 * Reads one PROPFIND answer. Returns what is directly inside `folder`: sub-folders and
 * files with their sizes. An entry outside `root` is ignored, so a server cannot point
 * the import somewhere else.
 */
export function parseListing(xml, folder, root) {
  const entries = [];
  for (const block of xml.split(/<(?:[A-Za-z0-9_-]+:)?response(?:\s[^>]*)?>/i).slice(1)) {
    const href = tag('href').exec(block)?.[1];
    if (!href) continue;
    let target;
    try {
      target = new URL(unescape(href.trim()), folder);
    } catch {
      continue;
    }
    if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname)) continue;
    if (target.pathname === folder.pathname) continue;
    let relativePath;
    try {
      relativePath = decodeURIComponent(target.pathname.slice(root.pathname.length)).replace(/\/$/, '');
    } catch {
      continue;
    }
    const parts = relativePath.split('/');
    if (!relativePath || parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\')))
      continue;
    const collection = /<(?:[A-Za-z0-9_-]+:)?collection\b/i.test(tag('resourcetype').exec(block)?.[1] ?? '');
    if (collection) {
      if (!target.pathname.endsWith('/')) target.pathname += '/';
      entries.push({ folder: target });
      continue;
    }
    const size = Number(tag('getcontentlength').exec(block)?.[1]?.trim());
    if (!Number.isSafeInteger(size) || size < 0) continue;
    entries.push({ file: { relativePath, locator: target.href, size, sha256: null, kind: 'rom' } });
  }
  return entries;
}

export async function createConnector({ plugin, fetch, secrets }) {
  const settings = JSON.parse(await readFile(join(plugin.directory, 'settings.json'), 'utf8'));
  const root = folderUrl(settings);
  const headers = authorization(secrets);
  return {
    id: plugin.manifest.id,
    scheme: 'custom',
    writable: false,
    async list() {
      const files = [];
      const pending = [root];
      const seen = new Set([root.pathname]);
      while (pending.length) {
        const folder = pending.shift();
        const response = await fetch(folder.href, {
          method: 'PROPFIND',
          headers: { ...headers, depth: '1' },
        });
        if (response.status !== 207) throw new Error(`The folder answered ${response.status}`);
        for (const entry of parseListing(Buffer.from(response.body).toString('utf8'), folder, root)) {
          if (entry.file) files.push(entry.file);
          else if (!seen.has(entry.folder.pathname)) {
            seen.add(entry.folder.pathname);
            pending.push(entry.folder);
          }
          if (files.length > MAX_FILES || seen.size > MAX_FOLDERS)
            throw new Error('The folder is too large to import in one pass');
        }
      }
      return files.sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1));
    },
    async read(object, start, endInclusive) {
      const target = new URL(object.locator);
      if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname))
        throw new Error('That file is outside the folder');
      const response = await fetch(target.href, {
        method: 'GET',
        headers: { ...headers, range: `bytes=${start}-${endInclusive}` },
      });
      if (response.status === 206) return response.body;
      // A server without ranges sends the whole file.
      if (response.status === 200) return response.body.subarray(start, endInclusive + 1);
      throw new Error(`The file answered ${response.status}`);
    },
  };
}
