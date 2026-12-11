#!/usr/bin/env node
/**
 * Installs every mirrored core through the server's own download code and fails unless each one
 * verified and no request went to libretro. Run after the mirror release is public and the pin
 * file lists it, before the refresh is proposed.
 */
const { upstreamPlayerCatalog } = await import(
  '../../apps/server/dist/src/player-catalog-upstream.js'
);
const { pinnedMirror } = await import('../../apps/server/dist/src/player-catalog-pins.js');
const { downloadCatalogPlayer } = await import('../../apps/server/dist/src/player-download.js');

const mirrored = new Set(pinnedMirror.sha256);
const original = globalThis.fetch;
const hosts = {};
globalThis.fetch = (url, init) => {
  const host = new URL(url).hostname;
  hosts[host] = (hosts[host] ?? 0) + 1;
  return original(url, init);
};
let installed = 0;
const failed = [];
for (const entry of upstreamPlayerCatalog) {
  if (!entry.available) continue;
  if (!entry.upstream.resources.every((resource) => mirrored.has(resource.sha256))) continue;
  try {
    await downloadCatalogPlayer(entry);
    installed += 1;
  } catch (error) {
    failed.push(`${entry.id}: ${error.message}`);
  }
}
const upstream = Object.keys(hosts).filter((host) => host.endsWith('libretro.com'));
console.log(JSON.stringify({ installed, failed, hosts }));
if (failed.length || upstream.length || installed * 2 !== mirrored.size) {
  console.error('The mirror release does not supply every file the pin file lists.');
  process.exit(1);
}
