#!/usr/bin/env node
/**
 * Assemble a release that republishes exact pinned libretro pairs with their source.
 *
 * A pair is included only when its licence allows it and both revisions it was built from can
 * be read from its own bytes and found in the public repositories. Everything else is listed
 * with the reason and keeps its upstream addresses. Publishes nothing: it fills a directory.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coreRepositories, gplv2Review, licenceGroup, needsGplv2Review } from './mirror-policy.mjs';

const FRONTEND = 'libretro/RetroArch';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Printable strings in the program, as the build wrote them. */
function strings(wasm) {
  return wasm.toString('latin1').match(/[\x20-\x7e]{7,80}/g) ?? [];
}

/**
 * The frontend prints its revision as a bare seven-digit abbreviation. The core reports
 * "<version> <abbreviation>" through the libretro version call. Both only self-report an
 * input revision; they do not prove a clean tree.
 */
export function embeddedRevisions(wasm) {
  const bare = new Set();
  const versioned = new Set();
  for (const text of strings(wasm)) {
    const trimmed = text.trim();
    if (/^[0-9a-f]{7}$/.test(trimmed)) {
      if (/[a-f]/.test(trimmed) && /[0-9]/.test(trimmed) && new Set(trimmed).size > 3)
        bare.add(trimmed);
      continue;
    }
    const match = /^[\x21-\x7e]{1,24}?[ \-+(]{1,2}g?([0-9a-f]{7})\)?$/.exec(trimmed);
    // An abbreviation can be all digits (PCSX ReARMed's was); the repository lookup decides.
    if (match?.[1] && /[0-9]/.test(match[1])) versioned.add(match[1]);
  }
  const lettersFirst = (a, b) => Number(/[a-f]/.test(b)) - Number(/[a-f]/.test(a));
  return { bare: [...bare], versioned: [...versioned].sort(lettersFirst) };
}

/** Why a pair is or is not republished. Pure: `resolved` carries what the repositories said. */
export function mirrorDecision({ core, licence, resolved, review = gplv2Review }) {
  const group = licenceGroup(licence);
  if (group === 'non-commercial')
    return { mirror: false, reason: 'Non-commercial terms; held back by owner decision.' };
  if (needsGplv2Review(licence) && review[core]?.terms !== 'or-later')
    return {
      mirror: false,
      reason:
        review[core]?.terms === 'only'
          ? 'GPL version 2 only, linked with a GPL version 3 frontend; held back.'
          : review[core]?.terms === 'unclear'
            ? `GPL version 2, and its source does not settle whether a later version is allowed. ${review[core].note ?? ''}`.trim()
            : 'GPL version 2: not yet checked whether a later version is allowed.',
    };
  if (!resolved?.frontend) return { mirror: false, reason: 'Frontend revision not found.' };
  if (!resolved?.core) return { mirror: false, reason: 'Core revision not found in its bytes.' };
  return { mirror: true, reason: null };
}

async function commit(repository, revision, token) {
  const response = await fetch(`https://api.github.com/repos/${repository}/commits/${revision}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'emulation-server-core-mirror',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (response.status === 404 || response.status === 422) return null;
  if (!response.ok) throw new Error(`Revision lookup failed (HTTP ${response.status})`);
  const body = await response.json();
  return /^[a-f0-9]{40}$/.test(body.sha) && body.sha.startsWith(revision) ? body.sha : null;
}

/** Exactly one candidate may name a commit; two would mean the bytes do not say which. */
async function only(repository, candidates, token, cache) {
  const found = new Set();
  for (const candidate of candidates.slice(0, 16)) {
    const key = `${repository}@${candidate}`;
    if (!cache.has(key)) cache.set(key, await commit(repository, candidate, token));
    const full = cache.get(key);
    if (full) found.add(full);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** The tree at one commit with its submodules, without history, as one archive. */
async function sourceArchive(repository, revision, output, scratch) {
  const tree = join(scratch, revision);
  await rm(tree, { recursive: true, force: true });
  await mkdir(tree, { recursive: true });
  const git = (...argv) =>
    execFileSync('git', ['-c', 'advice.detachedHead=false', ...argv], {
      cwd: tree,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  git('init', '--quiet');
  git('fetch', '--quiet', '--depth=1', `https://github.com/${repository}.git`, revision);
  git('checkout', '--quiet', 'FETCH_HEAD');
  git('submodule', 'update', '--quiet', '--init', '--recursive', '--depth=1');
  execFileSync('tar', ['--exclude=.git', '-czf', output, '-C', scratch, revision]);
  await rm(tree, { recursive: true, force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [pairs, output, ...flags] = process.argv.slice(2);
  if (!pairs || !output || flags.some((flag) => flag !== '--sources'))
    throw new Error('Usage: mirror-upstream-pins.mjs PAIRS_DIRECTORY NEW_DIRECTORY [--sources]');
  const { upstreamPlayerCatalog } = await import(
    '../../apps/server/dist/src/player-catalog-upstream.js'
  );
  const token = process.env.GITHUB_TOKEN;
  const cache = new Map();
  await mkdir(output);
  const rows = [];
  const sources = new Map();
  for (const entry of upstreamPlayerCatalog.filter((entry) => entry.available)) {
    const [loader, program] = entry.upstream.resources;
    const core = program.file.replace(/_libretro\.wasm$/, '');
    const bytes = [];
    for (const resource of [loader, program]) {
      const file = await readFile(join(pairs, resource.file));
      if (file.length !== resource.sizeBytes || sha256(file) !== resource.sha256)
        throw new Error(`Not the pinned bytes: ${resource.file}`);
      bytes.push(file);
    }
    const licence = entry.provenance.license;
    const { bare, versioned } = embeddedRevisions(bytes[1]);
    const repository = coreRepositories[core];
    // Lookups are skipped for pairs the licence already holds back.
    const allowed = mirrorDecision({ core, licence, resolved: { frontend: 'x', core: 'x' } });
    const resolved = allowed.mirror
      ? {
          frontend: await only(FRONTEND, [...bare, ...versioned], token, cache),
          core: repository
            ? await only(repository, versioned.length ? versioned : bare, token, cache)
            : null,
        }
      : null;
    const decision = mirrorDecision({ core, licence, resolved });
    const row = {
      id: entry.id,
      core,
      licence,
      group: licenceGroup(licence),
      mirrored: decision.mirror,
      reason: decision.reason,
      files: [loader, program].map(({ file, sizeBytes, sha256 }) => ({ file, sizeBytes, sha256 })),
    };
    if (decision.mirror) {
      row.source = [
        { repository: FRONTEND, commit: resolved.frontend },
        { repository, commit: resolved.core },
      ].map((source) => ({
        ...source,
        url: `https://github.com/${source.repository}/tree/${source.commit}`,
        archive: `${source.repository.replace('/', '-')}-${source.commit.slice(0, 12)}.source.tar.gz`,
      }));
      for (const source of row.source) sources.set(source.archive, source);
      for (const resource of [loader, program])
        await copyFile(join(pairs, resource.file), join(output, resource.file));
    }
    rows.push(row);
    console.error(
      `${decision.mirror ? 'mirror' : 'hold  '} ${core}${decision.reason ? `: ${decision.reason}` : ''}`,
    );
  }
  const archives = [];
  if (flags.includes('--sources')) {
    const scratch = join(output, '.source-work');
    for (const [name, source] of sources) {
      await sourceArchive(source.repository, source.commit, join(output, name), scratch);
      const file = await readFile(join(output, name));
      archives.push({ file: name, ...source, sizeBytes: file.length, sha256: sha256(file) });
    }
    await rm(scratch, { recursive: true, force: true });
  }
  const mirrored = rows.filter((row) => row.mirrored);
  await writeFile(
    join(output, 'SOURCES.json'),
    `${JSON.stringify({ schemaVersion: 1, method: 'Revisions are the abbreviations each program reports about itself, resolved through the repository commit API. They identify build inputs; they do not prove a clean tree.', pairs: rows, archives }, null, 2)}\n`,
    { flag: 'wx' },
  );
  const held = rows.filter((row) => !row.mirrored);
  await writeFile(
    join(output, 'NOTES.md'),
    [
      `Exact copies of ${mirrored.length} libretro web builds the server pins, with the source each was built from.`,
      '',
      'Every program contains the RetroArch frontend (GPL-3.0-or-later) and one core under the licence listed in `SOURCES.json`. The matching source archives are attached to this release.',
      '',
      `## Not included (${held.length})`,
      '',
      '| Core | Licence | Why |',
      '| --- | --- | --- |',
      ...held.map((row) => `| ${row.core} | ${row.licence} | ${row.reason} |`),
      '',
    ].join('\n'),
    { flag: 'wx' },
  );
  await writeFile(
    join(output, 'mirrored-sha256.json'),
    `${JSON.stringify(
      mirrored.flatMap((row) => row.files.map((file) => file.sha256)),
      null,
      2,
    )}\n`,
    { flag: 'wx' },
  );
  console.log(
    JSON.stringify({
      mirrored: mirrored.length,
      held: held.length,
      bytes: mirrored.reduce(
        (sum, row) => sum + row.files[0].sizeBytes + row.files[1].sizeBytes,
        0,
      ),
      sourceArchives: archives.length,
    }),
  );
}
