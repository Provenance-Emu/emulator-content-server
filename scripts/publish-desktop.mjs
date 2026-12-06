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
    if (entry.isDirectory() && !entry.name.endsWith('.app')) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

async function directFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(directory, entry.name));
}

const assets = [];
const checksums = [];
for (const extension of suffixes) {
  const directory =
    platform === 'linux' ? join(source, extension === '.deb' ? 'deb' : 'appimage') : source;
  const candidates = platform === 'linux' ? await directFiles(directory) : await walk(directory);
  const matches = candidates.filter((file) => extname(file) === extension);
  if (matches.length !== 1) {
    const matchingPaths =
      matches.length ? matches.map((file) => `  ${file}`).join('\n') : '  (none)';
    throw new Error(
      [
        `Expected one ${extension} installer, found ${matches.length}`,
        `Searched: ${directory}`,
        'Matching candidates:',
        matchingPaths,
      ].join('\n'),
    );
  }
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
  execFileSync('gh', ['release', 'upload', tag, ...assets, sums], { stdio: 'inherit' });
}
