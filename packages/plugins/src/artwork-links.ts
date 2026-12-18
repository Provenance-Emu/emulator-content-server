import { isBuiltinArtworkUrl } from './jaguar-cd-artwork.js';

const PNG = [137, 80, 78, 71, 13, 10, 26, 10];

/**
 * Libretro thumbnail repositories store many alternate names as git symlinks. GitHub's raw host
 * serves a symlink as its target path in plain text, not the image. Return the target's raw URL
 * when `bytes` is such a link, so the caller can fetch the real image. Only targets that stay
 * inside the allowed artwork catalogs are returned.
 */
export function artworkLinkTarget(url: string, bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > 512 || PNG.every((value, index) => bytes[index] === value))
    return undefined;
  const text = Buffer.from(bytes).toString('utf8').trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: link targets never hold control characters.
  if (!/\.(png|jpe?g)$/i.test(text) || /[\0-\x1f\\]/.test(text) || text.startsWith('/'))
    return undefined;
  let base: URL;
  try {
    base = new URL(url);
  } catch {
    return undefined;
  }
  const segments = base.pathname.split('/').slice(1, -1).map(decodeURIComponent);
  for (const part of text.split('/')) {
    if (part === '..') {
      // Never climb above /owner/repo/revision.
      if (segments.length <= 3) return undefined;
      segments.pop();
    } else if (part && part !== '.') segments.push(part);
  }
  const target = `${base.origin}/${segments.map(encodeURIComponent).join('/')}`;
  return target !== url && isBuiltinArtworkUrl(target) ? target : undefined;
}
