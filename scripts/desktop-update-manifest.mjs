// Writes the signed manifest the desktop app reads to update itself.
//
//   node scripts/desktop-update-manifest.mjs <tag> <directory> <version>
//
// <directory> holds the update files and, beside each, the `.sig` that
// `tauri signer sign` wrote. A platform without a signature is left out, so its
// installed apps simply stay as they are. The manifest is written into the
// directory as desktop-update.json.
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repository = 'Provenance-Emu/emulator-content-server';

/** The file each platform's installed app downloads, by updater target. */
export function updateFiles(tag) {
  if (tag !== 'nightly' && !/^v[0-9][a-zA-Z0-9.-]*$/.test(tag))
    throw new Error('A nightly or version release tag is required');
  const label = tag === 'nightly' ? tag : tag.slice(1);
  return {
    // The notarized app as an archive: the updater cannot open a disk image.
    'darwin-aarch64': 'ecs-desktop-macos-arm64.app.tar.gz',
    'windows-x86_64': `Emulation-Server-${label}-windows-x64.msi`,
    'linux-x86_64': `Emulation-Server-${label}-linux-x64.AppImage`,
  };
}

export function updateManifest({ tag, version, date, signatures }) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(version))
    throw new Error(`"${version}" is not a version the updater can compare`);
  const platforms = {};
  for (const [target, name] of Object.entries(updateFiles(tag))) {
    const signature = signatures[name]?.trim();
    if (!signature) continue;
    platforms[target] = {
      signature,
      url: `https://github.com/${repository}/releases/download/${tag}/${name}`,
    };
  }
  if (Object.keys(platforms).length === 0) throw new Error('No signed update file was found');
  return { version, pub_date: date, platforms };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [tag, directory, version] = process.argv.slice(2);
  if (!tag || !directory || !version)
    throw new Error('Usage: desktop-update-manifest.mjs <tag> <directory> <version>');
  const folder = resolve(directory);
  const signatures = {};
  for (const name of Object.values(updateFiles(tag))) {
    try {
      signatures[name] = await readFile(join(folder, `${name}.sig`), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const manifest = updateManifest({ tag, version, date: new Date().toISOString(), signatures });
  await writeFile(join(folder, 'desktop-update.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Update manifest covers ${Object.keys(manifest.platforms).join(', ')}`);
}
