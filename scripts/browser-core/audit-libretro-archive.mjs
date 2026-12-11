#!/usr/bin/env node
/**
 * Takes every offered libretro core from one dated nightly archive and starts it in the
 * unchanged production sandbox. Pins are written from this, not from web.libretro.com: the live
 * site moves every night, and only the dated archive can be fetched again to repair an install.
 *
 *   audit-libretro-archive.mjs --output=NEW_EXTERNAL_DIRECTORY [--date=YYYY-MM-DD]
 *
 * Without a date it takes the newest archive libretro still publishes. Headless and muted.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boundedDownload, LIBRETRO_LIMITS, parseCoreInfo } from './libretro-audit.mjs';

const ARCHIVES = 'https://buildbot.libretro.com/nightly/emscripten';
const MAX_ARCHIVE_BYTES = 800 * 1024 * 1024;

export function archiveUrl(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Date must be YYYY-MM-DD');
  return `${ARCHIVES}/${date}_RetroArch.7z`;
}

/** Newest first: today and the eight days before it, the longest libretro keeps an archive. */
export function candidateDates(today) {
  return Array.from({ length: 9 }, (_, back) =>
    new Date(today.getTime() - back * 86_400_000).toISOString().slice(0, 10),
  );
}

/** The sizes 7-Zip lists for the wanted members; throws when one is missing, doubled or a link. */
export function listedMembers(listing, wanted) {
  const found = new Map();
  for (const record of listing.split(/\n\s*\n/)) {
    const path = /^Path = (.+)$/m.exec(record)?.[1];
    if (!path || !wanted.includes(path)) continue;
    const attributes = /^Attributes = (.*)$/m.exec(record)?.[1] ?? '';
    if (
      found.has(path) ||
      /^(?:Symbolic Link|Hard Link) =/m.test(record) ||
      /\bl[rwx-]/.test(attributes) ||
      attributes.includes('D') ||
      /^Folder = \+$/m.test(record)
    )
      throw new Error(`Archive member is not one plain file: ${path}`);
    const size = Number(/^Size = (\d+)$/m.exec(record)?.[1]);
    if (!Number.isSafeInteger(size) || size <= 0)
      throw new Error(`Archive member has no size: ${path}`);
    found.set(path, size);
  }
  const missing = wanted.filter((path) => !found.has(path));
  if (missing.length) throw new Error(`Archive is missing: ${missing.join(', ')}`);
  return found;
}

async function newestDate() {
  for (const date of candidateDates(new Date())) {
    const response = await fetch(archiveUrl(date), {
      method: 'HEAD',
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (response.ok) return date;
    if (response.status !== 404 && response.status !== 410)
      throw new Error(`Could not look for the ${date} archive: HTTP ${response.status}`);
  }
  throw new Error('libretro publishes no dated archive from the last nine days');
}

async function downloadArchive(url, path) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3_600_000) });
  if (!response.ok || !response.body)
    throw new Error(`Archive download failed: HTTP ${response.status}`);
  const hash = createHash('sha256');
  const file = createWriteStream(path, { flags: 'wx', mode: 0o600 });
  let sizeBytes = 0;
  for await (const chunk of response.body) {
    sizeBytes += chunk.byteLength;
    if (sizeBytes > MAX_ARCHIVE_BYTES) {
      file.destroy();
      throw new Error('Archive exceeds its byte cap');
    }
    hash.update(chunk);
    if (!file.write(chunk)) await new Promise((drained) => file.once('drain', drained));
  }
  await new Promise((done, failed) => file.end((error) => (error ? failed(error) : done())));
  return { sizeBytes, sha256: hash.digest('hex') };
}

async function extract(archive, files, output) {
  // The same 7-Zip build the server ships for repairing an install.
  const SevenZip = createRequire(
    fileURLToPath(new URL('../../apps/server/package.json', import.meta.url)),
  )('7z-wasm');
  let listing = '';
  let listingMode = true;
  const seven = await SevenZip({
    print(line) {
      if (listingMode) listing += `${line}\n`;
    },
    printErr() {},
  });
  seven.FS.mkdir('/input');
  seven.FS.mount(seven.NODEFS, { root: resolve(archive, '..') }, '/input');
  seven.FS.mkdir('/output');
  seven.FS.mount(seven.NODEFS, { root: output }, '/output');
  const inside = `/input/${archive.split(/[\\/]/).at(-1)}`;
  seven.callMain(['l', inside, '-slt', '-bd']);
  const wanted = files.map((file) => `retroarch/${file}`);
  const sizes = listedMembers(listing, wanted);
  for (const [path, size] of sizes)
    if (size > LIBRETRO_LIMITS[path.endsWith('.js') ? 'js' : 'wasm'])
      throw new Error(`Archive member exceeds its byte cap: ${path}`);
  listingMode = false;
  seven.callMain(['x', inside, ...wanted, '-o/output', '-y', '-bd', '-bb0', '-mmt=1', '-spd']);
  for (const [path, size] of sizes)
    if ((await stat(join(output, path))).size !== size)
      throw new Error(`Extracted size differs from the listing: ${path}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const repository = fileURLToPath(new URL('../..', import.meta.url));
  const options = Object.fromEntries(
    process.argv.slice(2).map((argument) => {
      const match = /^--(date|output)=(.+)$/.exec(argument);
      if (!match)
        throw new Error(
          'Usage: audit-libretro-archive.mjs --output=NEW_EXTERNAL_DIRECTORY [--date=YYYY-MM-DD]',
        );
      return [match[1], match[2]];
    }),
  );
  if (!options.output) throw new Error('--output is required');
  const output = resolve(options.output);
  const parent = await realpath(resolve(output, '..'));
  const within = relative(repository, join(parent, output.split(/[\\/]/).at(-1)));
  if (!isAbsolute(within) && within !== '..' && !within.startsWith('../'))
    throw new Error('Audit output must be outside the repository');
  await mkdir(output);

  const { upstreamCorePins } = await import(
    '../../apps/server/dist/src/player-catalog-upstream-data.js'
  );
  const { addedCorePins } = await import('../../apps/server/dist/src/player-catalog-added.js');
  const cores = [...upstreamCorePins, ...addedCorePins].map((pin) =>
    pin.module.replace(/_libretro\.wasm$/, ''),
  );

  const date = options.date ?? (await newestDate());
  const url = archiveUrl(date);
  const archivePath = join(output, `${date}_RetroArch.7z`);
  console.error(`Downloading ${url}`);
  const archive = { date, url, ...(await downloadArchive(url, archivePath)) };
  await writeFile(join(output, 'archive.json'), `${JSON.stringify(archive, null, 2)}\n`);

  const extracted = join(output, 'extracted');
  await mkdir(extracted);
  await extract(
    archivePath,
    cores.flatMap((core) => [`${core}_libretro.js`, `${core}_libretro.wasm`]),
    extracted,
  );
  await rename(join(extracted, 'retroarch'), join(output, 'pairs'));
  await rm(extracted, { recursive: true });
  await rm(archivePath);

  // GitHub refuses most unsigned requests from shared CI addresses. The token goes to
  // api.github.com only, never to libretro.
  const github = process.env.GITHUB_TOKEN;
  const revision = JSON.parse(
    (
      await boundedDownload(
        'https://api.github.com/repos/libretro/libretro-super/commits/master',
        1024 * 1024,
        (address, init) =>
          fetch(address, {
            ...init,
            headers: {
              accept: 'application/vnd.github+json',
              'user-agent': 'emulation-server-core-audit',
              ...(github ? { authorization: `Bearer ${github}` } : {}),
            },
          }),
      )
    ).bytes,
  ).sha;
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Missing immutable core-info revision');
  const records = [];
  for (const core of cores) {
    const record = { core, artifacts: {}, errors: [] };
    for (const extension of ['js', 'wasm']) {
      const bytes = await readFile(join(output, 'pairs', `${core}_libretro.${extension}`));
      record.artifacts[extension] = {
        url: `${url}#retroarch/${core}_libretro.${extension}`,
        status: 'downloaded',
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    }
    const infoUrl = `https://raw.githubusercontent.com/libretro/libretro-super/${revision}/dist/info/${core}_libretro.info`;
    try {
      const info = await boundedDownload(infoUrl, 256 * 1024);
      record.info = {
        url: infoUrl,
        sha256: info.sha256,
        fields: parseCoreInfo(info.bytes.toString('utf8')),
      };
    } catch (error) {
      record.errors.push(`info: ${error.message}`);
    }
    records.push(record);
  }
  await writeFile(join(output, 'downloads.json'), JSON.stringify(records, null, 2));

  const { smokeLibretroPairs } = await import('./libretro-runtime-audit.mjs');
  const { results, sandboxSha256 } = await smokeLibretroPairs(
    cores.map((core) => ({
      core,
      loaderPath: join(output, 'pairs', `${core}_libretro.js`),
      wasmPath: join(output, 'pairs', `${core}_libretro.wasm`),
    })),
    output,
  );
  const failed = results.filter(
    (result) => !result.ok || result.pageErrors.length || result.unexpectedRequests.length,
  );
  const summary = {
    archive,
    cores: cores.length,
    started: results.length - failed.length,
    failed: failed.map((result) => result.core),
    infoRevision: revision,
    sandboxSha256,
  };
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}
