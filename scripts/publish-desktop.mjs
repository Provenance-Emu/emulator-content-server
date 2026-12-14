import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const tag = process.argv[2];
if (!tag || (tag !== 'nightly' && !/^v[0-9][a-zA-Z0-9.-]*$/.test(tag)))
  throw new Error('A version release tag is required');
const version = tag === 'nightly' ? tag : tag.slice(1);
const platform = process.platform;
const target = process.argv.slice(4).find((arg) => arg.startsWith('--arch='));
if (target !== undefined && (platform !== 'darwin' || target !== '--arch=arm64'))
  throw new Error('Only a macOS arm64 installer can override the host architecture');
const architecture = target === undefined ? process.arch : 'arm64';
const suffixes =
  platform === 'win32' ? ['.msi'] : platform === 'linux' ? ['.deb', '.AppImage'] : ['.dmg'];
const source = resolve(process.argv[3] ?? 'apps/tray/src-tauri/target/release/bundle');
const output = resolve('dist-release/desktop');
await mkdir(output, { recursive: true });

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    // Tauri keeps linuxdeploy's own AppImages in bundle/appimage/tools.
    if (entry.isDirectory() && entry.name === 'tools') continue;
    if (entry.isDirectory() && !entry.name.endsWith('.app')) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}
const candidates = await walk(source);
const assets = [];
const checksums = [];
for (const extension of suffixes) {
  const matches = candidates.filter((file) => extname(file) === extension);
  if (matches.length !== 1)
    throw new Error(
      `Expected one ${extension} installer, found ${matches.length}: ${matches.join(', ')}`,
    );
  const label = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : platform;
  const name = `Emulation-Server-${version}-${label}-${architecture}${extension}`;
  const target = join(output, name);
  await copyFile(matches[0], target);
  checksums.push(
    `${createHash('sha256')
      .update(await readFile(target))
      .digest('hex')}  ${name}`,
  );
  assets.push(target);
}
const sums = join(output, `SHA256SUMS-desktop-${platform}-${architecture}.txt`);
await writeFile(sums, `${checksums.join('\n')}\n`);
if (!process.argv.includes('--stage-only')) {
  // A build run again for the same release replaces its installers, such as a notarized Mac
  // app taking the place of an unsigned one.
  execFileSync('gh', ['release', 'upload', tag, ...assets, sums, '--clobber'], {
    stdio: 'inherit',
  });
}
