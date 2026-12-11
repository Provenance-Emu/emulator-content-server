#!/usr/bin/env node
/**
 * Writes apps/server/src/player-catalog-pins.ts, the one file a refresh changes.
 *
 *   refresh-upstream-pins.mjs AUDIT_DIRECTORY
 *     Pins every offered core to the dated archive an audit (audit-libretro-archive.mjs)
 *     extracted and started. Clears the mirror list, because the new files are not mirrored yet.
 *     Changes nothing when the audit is of the archive already pinned.
 *
 *   refresh-upstream-pins.mjs --mirror TAG RELEASE_DIRECTORY
 *     Keeps the pins and records a published mirror release (mirror-upstream-pins.mjs output).
 *
 * Any core that did not start, lost a file, or changed its licence or required files stops the
 * refresh: the archive must supply every offered core, so pins never mix dates.
 */
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gplv2Review, licenceGroup } from './mirror-policy.mjs';

const PINS_FILE = fileURLToPath(
  new URL('../../apps/server/src/player-catalog-pins.ts', import.meta.url),
);
const SHA256 = /^[a-f0-9]{64}$/;
const LIMITS = { js: 8 * 1024 * 1024, wasm: 64 * 1024 * 1024 };
export const MIRROR_TAG = /^browser-core-mirror-\d{4}\.\d{2}\.\d{2}\.\d+$/;
const MIRROR_BASE = 'https://github.com/Provenance-Emu/emulator-content-server/releases/download';

/** Files a core cannot run without, from its own information. Optional ones may come and go. */
function requiredFiles(fields) {
  return Object.entries(fields)
    .filter(
      ([key, path]) =>
        /^firmware\d+_path$/.test(key) && path && fields[key.replace('_path', '_opt')] !== 'true',
    )
    .map(([, path]) => path)
    .sort();
}

/**
 * libretro has been renaming licences to SPDX identifiers, so the text may differ. What needs a
 * person is a move between the groups that decide republishing, or "version 2 only" on a core
 * whose source was read as allowing later versions.
 */
function licenceProblem(core, pinned, fresh) {
  if (!fresh) return 'no licence is stated';
  if (licenceGroup(pinned) !== licenceGroup(fresh)) return `${pinned} to ${fresh}`;
  if (gplv2Review[core]?.terms === 'or-later' && /GPL-?v?2(?:\.0)?-only/i.test(fresh))
    return `${fresh}, but its source was read as "or later"`;
  return null;
}

/** The loader and program pins for one core, or the reason it cannot be refreshed. */
export function refreshedPair(pin, record, smoke) {
  const core = pin.module.replace(/_libretro\.wasm$/, '');
  if (
    record?.core !== core ||
    smoke?.core !== core ||
    !smoke.ok ||
    smoke.origin !== 'null' ||
    !smoke.productionSandbox ||
    smoke.pageErrors.length ||
    smoke.unexpectedRequests.length
  )
    throw new Error(`Did not start in the production sandbox: ${core}`);
  const { js, wasm } = record.artifacts;
  for (const [extension, artifact] of [
    ['js', js],
    ['wasm', wasm],
  ])
    if (
      artifact?.status !== 'downloaded' ||
      !SHA256.test(artifact.sha256) ||
      !Number.isSafeInteger(artifact.bytes) ||
      artifact.bytes <= 0 ||
      artifact.bytes > LIMITS[extension]
    )
      throw new Error(`Missing or oversized file: ${core}`);
  if (!record.info) throw new Error(`Missing core information: ${core}`);
  // The catalog's licence and required files are reviewed by hand; a change needs that review.
  const licence = licenceProblem(core, pin.license, record.info.fields.license);
  if (licence) throw new Error(`Licence changed, review it first: ${core} (${licence})`);
  const pinned = pin.firmware
    .filter((file) => !file.optional)
    .map((file) => file.path)
    .sort();
  if (!pin.firmwareReviewed && requiredFiles(record.info.fields).join('|') !== pinned.join('|'))
    throw new Error(`Required files changed, review them first: ${core}`);
  return [
    [js.bytes, js.sha256],
    [wasm.bytes, wasm.sha256],
  ];
}

/** The generated file, formatted the way `biome format` leaves it. */
export function pinsSource({ archive, pairs, mirror }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(archive.date)) throw new Error('Archive date required');
  if (
    archive.url !== `https://buildbot.libretro.com/nightly/emscripten/${archive.date}_RetroArch.7z`
  )
    throw new Error('Archive address does not match its date');
  if (!SHA256.test(archive.sha256) || !Number.isSafeInteger(archive.sizeBytes))
    throw new Error('Archive pin required');
  if (mirror.tag !== null && !MIRROR_TAG.test(mirror.tag)) throw new Error('Mirror tag is invalid');
  if (mirror.sha256.some((hash) => !SHA256.test(hash))) throw new Error('Mirror list is invalid');
  if (mirror.tag === null && mirror.sha256.length) throw new Error('Mirror list has no release');
  const pinned = new Set(Object.values(pairs).flatMap((pair) => pair.map(([, hash]) => hash)));
  if (mirror.sha256.some((hash) => !pinned.has(hash)))
    throw new Error('Mirror lists a file that is not pinned');
  const lines = [
    '// Generated by scripts/browser-core/refresh-upstream-pins.mjs. Do not edit by hand.',
    '// A refresh of the libretro cores changes this file and nothing else.',
    '',
    '/** The dated libretro archive every pair below was extracted from and started from. */',
    'export const pinnedArchive = {',
    `  date: '${archive.date}',`,
    `  url: '${archive.url}',`,
    `  sizeBytes: ${archive.sizeBytes},`,
    `  sha256: '${archive.sha256}',`,
    '};',
    '',
    '/** Loader then program, each as size and SHA-256, by program file name. */',
    'export const pinnedPairs: Readonly<',
    '  Record<string, readonly [readonly [number, string], readonly [number, string]]>',
    '> = {',
  ];
  for (const [module, [loader, wasm]] of Object.entries(pairs)) {
    if (!/^[A-Za-z0-9_]+_libretro\.wasm$/.test(module)) throw new Error('Program name is invalid');
    const key = /^[A-Za-z_][A-Za-z0-9_]*$/.test(module) ? module : `'${module}'`;
    lines.push(
      `  ${key}: [`,
      `    [${loader[0]}, '${loader[1]}'],`,
      `    [${wasm[0]}, '${wasm[1]}'],`,
      '  ],',
    );
  }
  lines.push(
    '};',
    '',
    '/**',
    ' * Pinned files this repository republishes with their source, by SHA-256. A file that is not',
    ' * listed keeps its libretro addresses. Empty until the mirror release for these pins is public.',
    ' */',
    'export const pinnedMirror: { base: string; sha256: readonly string[] } = {',
  );
  lines.push(`  base: '${mirror.tag === null ? '' : `${MIRROR_BASE}/${mirror.tag}`}',`);
  lines.push(
    mirror.sha256.length ? '  sha256: [' : '  sha256: [],',
    ...mirror.sha256.map((hash) => `    '${hash}',`),
    ...(mirror.sha256.length ? ['  ],'] : []),
    '};',
    '',
  );
  return lines.join('\n');
}

async function currentPins() {
  return import('../../apps/server/dist/src/player-catalog-pins.js');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args[0] === '--mirror' && args.length === 3) {
    const [, tag, directory] = args;
    const { pinnedArchive, pinnedPairs } = await currentPins();
    const sha256 = JSON.parse(await readFile(join(directory, 'mirrored-sha256.json'), 'utf8'));
    await writeFile(
      PINS_FILE,
      pinsSource({ archive: pinnedArchive, pairs: pinnedPairs, mirror: { tag, sha256 } }),
    );
    console.log(JSON.stringify({ mirror: tag, files: sha256.length }));
  } else if (args.length === 1 && !args[0].startsWith('--')) {
    const [directory] = args;
    const read = async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'));
    const [archive, records, smokes] = [
      await read('archive.json'),
      await read('downloads.json'),
      await read('smokes.json'),
    ];
    const { upstreamCorePins } = await import(
      '../../apps/server/dist/src/player-catalog-upstream-data.js'
    );
    const { addedCorePins } = await import('../../apps/server/dist/src/player-catalog-added.js');
    const { upstreamPlayerCatalog } = await import(
      '../../apps/server/dist/src/player-catalog-upstream.js'
    );
    const pairs = {};
    const failures = [];
    // The reviewed set first, then the cores added later; the file keeps that order.
    for (const pin of [...upstreamCorePins, ...addedCorePins]) {
      const core = pin.module.replace(/_libretro\.wasm$/, '');
      // The catalog entry carries hand-reviewed overrides of the core's own information.
      const offered = upstreamPlayerCatalog.find((entry) => entry.id === pin.id);
      try {
        const record = records.find((row) => row.core === core);
        const pair = refreshedPair(
          {
            ...pin,
            firmwareReviewed:
              JSON.stringify(offered.provenance.firmware) !== JSON.stringify(pin.firmware),
          },
          record,
          smokes.find((row) => row.core === core),
        );
        for (const [index, extension] of ['js', 'wasm'].entries()) {
          const path = join(directory, 'pairs', `${core}_libretro.${extension}`);
          const [bytes, sha256] = pair[index];
          if ((await stat(path)).size !== bytes)
            throw new Error(`File changed since audit: ${core}`);
          if (
            createHash('sha256')
              .update(await readFile(path))
              .digest('hex') !== sha256
          )
            throw new Error(`File changed since audit: ${core}`);
        }
        pairs[pin.module] = pair;
      } catch (error) {
        failures.push(error.message);
      }
    }
    if (failures.length) {
      for (const failure of failures) console.error(failure);
      throw new Error(`${failures.length} cores stop this refresh; the pins are unchanged.`);
    }
    // The same archive and files: leave the file, and the mirror it lists, as they are.
    const { pinnedArchive, pinnedPairs } = await currentPins();
    const changed =
      pinnedArchive.sha256 !== archive.sha256 ||
      JSON.stringify(pinnedPairs) !== JSON.stringify(pairs);
    if (changed)
      await writeFile(PINS_FILE, pinsSource({ archive, pairs, mirror: { tag: null, sha256: [] } }));
    console.log(
      JSON.stringify({ archive: archive.date, cores: Object.keys(pairs).length, changed }),
    );
  } else
    throw new Error(
      'Usage: refresh-upstream-pins.mjs AUDIT_DIRECTORY | --mirror TAG RELEASE_DIRECTORY',
    );
}
