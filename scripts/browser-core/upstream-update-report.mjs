#!/usr/bin/env node
/**
 * Compares a fresh libretro audit (audit-libretro-web.mjs) with the emulator list the
 * server ships: which pinned cores have newer files upstream, and which upstream cores
 * the list does not offer yet. It changes nothing. The "Refresh browser cores" workflow
 * takes newer builds in; a core the list does not offer yet is added by hand.
 */
import { appendFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function started(smoke) {
  return Boolean(
    smoke?.ok &&
      smoke.productionSandbox &&
      smoke.pageErrors.length === 0 &&
      smoke.unexpectedRequests.length === 0,
  );
}

export function updateReport({ catalog, records, smokes }) {
  const record = new Map(records.map((row) => [row.core, row]));
  const smoke = new Map(smokes.map((row) => [row.core, row]));
  const pinned = new Set();
  // A core the server builds itself is offered already, though it has no upstream pair.
  const offered = new Set(
    catalog.map((entry) => entry.id.replace(/^org\.libretro\./, '').replaceAll('-', '_')),
  );
  const changed = [];
  for (const entry of catalog) {
    const web = entry.upstream?.manifest.player?.web;
    if (!web) continue;
    const core = web.wasm.file.replace(/_libretro\.wasm$/, '');
    pinned.add(core);
    const { js, wasm } = record.get(core)?.artifacts ?? {};
    if (!js?.sha256 || !wasm?.sha256) continue;
    if (js.sha256 === web.loader.sha256 && wasm.sha256 === web.wasm.sha256) continue;
    changed.push({ core, name: entry.name, starts: started(smoke.get(core)) });
  }
  const added = records
    .filter(
      (row) =>
        !pinned.has(row.core) && !offered.has(row.core) && row.artifacts?.js && row.artifacts?.wasm,
    )
    .map((row) => ({
      core: row.core,
      name: row.info?.fields?.display_name ?? row.core,
      starts: started(smoke.get(row.core)),
    }));
  const order = (a, b) => (a.core < b.core ? -1 : 1);
  return { changed: changed.sort(order), added: added.sort(order), pinned: pinned.size };
}

export function reportMarkdown(report, date) {
  const row = (item) =>
    `| ${item.name} | \`${item.core}\` | ${item.starts ? 'Starts' : 'Does not start'} |`;
  const table = (items) =>
    ['| Emulator | Core | Start-up check |', '| --- | --- | --- |', ...items.map(row)].join('\n');
  const lines = [
    `Checked libretro's web builds on ${date} against the ${report.pinned} pinned libretro cores.`,
    '',
  ];
  if (report.changed.length === 0 && report.added.length === 0)
    lines.push('Nothing has changed upstream.');
  if (report.changed.length > 0)
    lines.push(
      `## Newer builds of cores the server offers (${report.changed.length})`,
      '',
      table(report.changed),
      '',
    );
  if (report.added.length > 0)
    lines.push(
      `## Cores the server does not offer yet (${report.added.length})`,
      '',
      table(report.added),
      '',
    );
  lines.push(
    'The start-up check loads each core in the production sandbox without a game. It says nothing about game compatibility or saves.',
    '',
    'To take newer builds in, run the **Refresh browser cores** workflow and merge the pull request it opens. Installed servers then show **Update** next to each emulator in Settings. A core the server does not offer yet is added to the emulator list by hand first.',
  );
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const directory = process.argv[2];
  if (!directory) throw new Error('Usage: upstream-update-report.mjs AUDIT_DIRECTORY');
  const { playerCatalog } = await import('../../apps/server/dist/src/player-catalog.js');
  const read = async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'));
  const report = updateReport({
    catalog: playerCatalog,
    records: await read('downloads.json'),
    smokes: await read('smokes.json'),
  });
  process.stdout.write(reportMarkdown(report, new Date().toISOString().slice(0, 10)));
  if (process.env.GITHUB_OUTPUT)
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `changes=${report.changed.length + report.added.length}\n`,
    );
}
