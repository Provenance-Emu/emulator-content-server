// Brings files in from a folder a web server lists as a page of links, the way nginx,
// Apache and most NAS file servers do. Copy this directory and put the folder's address
// in settings.json. Use it for files you have the right to copy.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_PAGES = 500;
const MAX_FILES = 5000;

export function folderUrl(settings) {
  const url = new URL(String(settings?.url ?? ''));
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('settings.json url must be a plain https address');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

/**
 * The links on one listing page that lead further into `root`: sub-folders (ending in /)
 * and files. Sort links, the parent folder and anything on another site are left out.
 */
export function parseLinks(html, page, root) {
  const folders = [];
  const files = [];
  for (const match of html.matchAll(/<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const raw = (match[1] ?? match[2] ?? '').replaceAll('&amp;', '&');
    if (!raw || raw.startsWith('?') || raw.startsWith('#')) continue;
    let target;
    try {
      target = new URL(raw, page);
    } catch {
      continue;
    }
    if (target.origin !== root.origin || target.search || target.hash) continue;
    // Only links that go deeper than the page they are on: never up, never sideways.
    if (!target.pathname.startsWith(page.pathname) || target.pathname === page.pathname) continue;
    let relativePath;
    try {
      relativePath = decodeURIComponent(target.pathname.slice(root.pathname.length));
    } catch {
      continue;
    }
    const folder = relativePath.endsWith('/');
    const parts = relativePath.replace(/\/$/, '').split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) continue;
    if (folder) folders.push(target);
    else files.push({ relativePath, locator: target.href });
  }
  return { folders, files };
}

export async function createConnector({ plugin, fetch }) {
  const settings = JSON.parse(await readFile(join(plugin.directory, 'settings.json'), 'utf8'));
  const root = folderUrl(settings);
  const inside = (href) => {
    const target = new URL(href);
    if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname))
      throw new Error('That file is outside the folder');
    return target.href;
  };
  return {
    id: plugin.manifest.id,
    scheme: 'custom',
    writable: false,
    async list() {
      const found = new Map();
      const pending = [root];
      const seen = new Set([root.pathname]);
      while (pending.length) {
        const page = pending.shift();
        const response = await fetch(page.href, { method: 'GET', headers: { accept: 'text/html' } });
        if (response.status !== 200) throw new Error(`The folder answered ${response.status}`);
        const links = parseLinks(Buffer.from(response.body).toString('utf8'), page, root);
        for (const folder of links.folders)
          if (!seen.has(folder.pathname)) {
            seen.add(folder.pathname);
            pending.push(folder);
          }
        for (const file of links.files) found.set(file.relativePath, file);
        if (seen.size > MAX_PAGES || found.size > MAX_FILES)
          throw new Error('The folder is too large to import in one pass');
      }
      const files = [];
      for (const file of [...found.values()].sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1))) {
        // A listing page does not say how large a file is in a form worth trusting.
        const head = await fetch(file.locator, { method: 'HEAD', headers: {} });
        const size = Number(head.headers['content-length']);
        if (head.status !== 200 || !Number.isSafeInteger(size) || size < 0) continue;
        files.push({ ...file, size, sha256: null, kind: 'rom' });
      }
      return files;
    },
    async read(object, start, endInclusive) {
      const response = await fetch(inside(object.locator), {
        method: 'GET',
        headers: { range: `bytes=${start}-${endInclusive}` },
      });
      if (response.status === 206) return response.body;
      if (response.status === 200) return response.body.subarray(start, endInclusive + 1);
      throw new Error(`The file answered ${response.status}`);
    },
  };
}
