import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContentRootSummary, LibraryJob } from '@ecs/client';
import { ContentError } from '@ecs/client';
import { get } from 'svelte/store';
import { createStatusBar, STALL_MS, summarize, volumeName } from '../src/lib/status-bar.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const job = (patch: Partial<LibraryJob>): LibraryJob => ({
  id: 'j',
  kind: 'match',
  scope: { rootId: 'r1' },
  options: {},
  state: 'completed',
  total: 10,
  processed: 10,
  saved: 0,
  review: 0,
  unmatched: 0,
  failed: 0,
  skipped: 0,
  currentSourceId: null,
  error: null,
  createdAt: ago(60_000),
  updatedAt: ago(60_000),
  interruptedCount: 0,
  ...patch,
});
const root = (id: string, path: string, online: boolean | null): ContentRootSummary => ({
  root: { id, path, label: id, libraryId: null, createdAt: ago(0) },
  indexedFileCount: 0,
  scanState: 'completed',
  lastScanAt: null,
  lastCheckAt: null,
  online,
  medium: null,
});

test('a folder belongs to the drive its path is on', () => {
  assert.equal(volumeName('/Volumes/Drobo/ROMs/Atari 2600'), 'Drobo');
  assert.equal(volumeName('/Users/joe/ROMs'), 'This computer');
  assert.equal(volumeName('/media/joe/Games/snes'), 'Games');
  assert.equal(volumeName('/mnt/nas/roms'), 'nas');
  assert.equal(volumeName('D:\\Games'), 'D:');
  assert.equal(volumeName('C:\\Games'), 'This computer');
  assert.equal(volumeName('\\\\studio\\roms\\gba'), 'roms');
});

test('every finished run counts toward review; running runs are listed', () => {
  const summary = summarize(
    [
      job({ id: 'old', review: 27, createdAt: ago(3_600_000) }),
      job({ id: 'new', review: 5, createdAt: ago(60_000) }),
      job({ id: 'lib', scope: { libraryId: 'l1' }, review: 12 }),
      job({ id: 'scan', kind: 'scan', state: 'running', processed: 3, updatedAt: ago(30_000) }),
      job({
        id: 'busy',
        scope: { rootId: 'r2' },
        state: 'running',
        review: 9,
        updatedAt: ago(30_000),
      }),
    ],
    [],
    NOW,
  );
  assert.equal(
    summary.review,
    44,
    'earlier runs keep their games waiting; the running run is left out',
  );
  assert.equal(summary.reviewJobId, 'old');
  assert.deepEqual(summary.running.map((j) => j.id).sort(), ['busy', 'scan']);
  assert.deepEqual(summary.stalled, []);
});

test('a paused run is stopped; a quiet run is still running', () => {
  const summary = summarize(
    [
      job({ id: 'paused', state: 'interrupted' }),
      job({ id: 'quiet', kind: 'scan', state: 'running', updatedAt: ago(STALL_MS + 1) }),
      job({
        id: 'folder',
        scope: { rootId: 'r9' },
        state: 'interrupted',
        createdAt: ago(9_000_000),
      }),
      job({ id: 'one-game', scope: { rootId: 'r9' }, createdAt: ago(1_000) }),
    ],
    [],
    NOW,
  );
  assert.deepEqual(
    summary.stalled.map((j) => j.id),
    ['paused', 'folder'],
    "a long scan that hasn't reported progress is never offered for restart, and a newer one-game lookup doesn't hide a paused folder run",
  );
  assert.deepEqual(
    summary.running.map((j) => j.id),
    ['quiet'],
  );
  assert.deepEqual(summary.quiet, ['quiet']);
});

test('a drive is offline only when every folder on it is', () => {
  const summary = summarize(
    [],
    [
      root('a', '/Volumes/Drobo/ROMs', false),
      root('b', '/Volumes/Drobo/ISOs', false),
      root('c', '/Volumes/Expansion/ROMs', false),
      root('d', '/Volumes/Expansion/Other', null),
      root('e', '/Users/joe/ROMs', true),
    ],
    NOW,
  );
  assert.deepEqual(
    summary.volumes.map((v) => [v.name, v.online, v.folders.length]),
    [
      ['Drobo', false, 2],
      ['Expansion', true, 2],
      ['This computer', true, 1],
    ],
  );
});

test('drives with the same name stay apart', () => {
  const summary = summarize(
    [],
    [
      root('a', '/media/alice/Games/snes', true),
      root('b', '/media/bob/Games/gba', false),
      root('c', '\\\\studio\\roms\\gba', true),
    ],
    NOW,
  );
  assert.deepEqual(
    summary.volumes.map((v) => [v.name, v.online]),
    [
      ['Games (bob)', false],
      ['Games (alice)', true],
      ['roms', true],
    ],
  );
});

test('a network share at an unusual path is its own drive', () => {
  const share = { ...root('a', '/srv/games', false), medium: 'network' };
  const summary = summarize([], [share, root('b', '/home/joe/ROMs', true)], NOW);
  assert.deepEqual(
    summary.volumes.map((v) => [v.name, v.online]),
    [
      ['games', false],
      ['This computer', true],
    ],
  );
});

test('drives with the same name and owner still get their own row', () => {
  const summary = summarize(
    [],
    [root('a', '/media/alice/Games/snes', true), root('b', '/run/media/alice/Games/gba', false)],
    NOW,
  );
  const names = summary.volumes.map((v) => v.name);
  assert.equal(new Set(names).size, 2);
  assert.deepEqual(names, ['Games (/run/media/alice/Games)', 'Games (/media/alice/Games)']);
});

test('a restart refused because the session ended leaves the owner view', async () => {
  const jobs = [job({ id: 'p', state: 'interrupted' })];
  const rejected: number[] = [];
  let loads = 0;
  const bar = createStatusBar(
    {
      async libraryJobs() {
        loads++;
        return { jobs, nextCursor: null };
      },
      async rootSummaries() {
        return { items: [] };
      },
      async resumeLibraryJob() {
        throw new ContentError(401, null);
      },
    } as never,
    {
      storage: { getItem: () => 'off', setItem: () => undefined },
      rejected: (status) => void rejected.push(status),
    },
  );
  await bar.refresh();
  await bar.resume(jobs[0] as LibraryJob);
  assert.deepEqual(rejected, [401]);
  assert.equal(get(bar).restartFailure, null);
  assert.equal(loads, 1, 'no further status checks after the session ended');
  bar.stop();
});

test('runs older than the first page still count', async () => {
  const pages: Record<string, { jobs: LibraryJob[]; nextCursor: string | null }> = {
    first: { jobs: [job({ id: 'new', scope: { rootId: 'r1' } })], nextCursor: 'p2' },
    p2: { jobs: [job({ id: 'old', scope: { rootId: 'r2' }, review: 4 })], nextCursor: null },
  };
  const bar = createStatusBar(
    {
      async libraryJobs(query: { cursor?: string }) {
        return pages[query.cursor ?? 'first'];
      },
      async rootSummaries() {
        return { items: [] };
      },
    } as never,
    { storage: { getItem: () => null, setItem: () => undefined } },
  );
  await bar.refresh();
  assert.equal(get(bar).summary?.review, 4);
  bar.stop();
});

test("blocked browser storage doesn't stop the bar", async () => {
  const bar = createStatusBar(
    {
      async libraryJobs() {
        return { jobs: [], nextCursor: null };
      },
      async rootSummaries() {
        return { items: [] };
      },
    } as never,
    {
      storage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
    },
  );
  assert.equal(get(bar).autoResume, true);
  bar.setAutoResume(false);
  assert.equal(get(bar).autoResume, false);
  await bar.refresh();
  assert.ok(get(bar).summary);
  bar.stop();
});

test('every paused run is restarted, one after another', async () => {
  let jobs = [
    job({ id: 'one', scope: { rootId: 'r1' }, state: 'interrupted' }),
    job({ id: 'two', scope: { rootId: 'r2' }, state: 'interrupted' }),
  ];
  const calls: string[] = [];
  const bar = createStatusBar(
    {
      async libraryJobs() {
        return { jobs, nextCursor: null };
      },
      async rootSummaries() {
        return { items: [] };
      },
      async resumeLibraryJob(id: string) {
        calls.push(id);
        jobs = jobs.map((j) =>
          j.id === id ? job({ ...j, state: 'running', updatedAt: new Date().toISOString() }) : j,
        );
        return { job: jobs.find((j) => j.id === id) as LibraryJob };
      },
    } as never,
    { storage: { getItem: () => null, setItem: () => undefined } },
  );
  await bar.refresh();
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.sort(), ['one', 'two']);
  assert.deepEqual([...get(bar).resumed].sort(), ['one', 'two']);
  bar.stop();
});

test('the bar warns when a drive drops off and restarts a paused run once', async () => {
  let roots = [root('a', '/Volumes/Drobo/ROMs', true)];
  let jobs = [job({ id: 'p', state: 'interrupted' })];
  const calls: string[] = [];
  const memory = new Map<string, string>();
  const bar = createStatusBar(
    {
      async libraryJobs() {
        return { jobs, nextCursor: null };
      },
      async rootSummaries() {
        return { items: roots };
      },
      async resumeLibraryJob(id: string) {
        calls.push(`resume ${id}`);
        jobs = [job({ id, state: 'running', updatedAt: new Date().toISOString() })];
        return { job: jobs[0] as LibraryJob };
      },
    } as never,
    {
      storage: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v) },
    },
  );
  await bar.refresh();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await bar.refresh();
  assert.deepEqual(calls, ['resume p']);
  assert.deepEqual(get(bar).resumed, ['p']);
  assert.deepEqual(get(bar).lost, []);

  roots = [root('a', '/Volumes/Drobo/ROMs', false)];
  await bar.refresh();
  assert.deepEqual(get(bar).lost, ['/Volumes/Drobo']);
  roots = [root('a', '/Volumes/Drobo/ROMs', true)];
  await bar.refresh();
  assert.deepEqual(get(bar).lost, [], 'the warning clears when the drive is back');

  bar.setAutoResume(false);
  assert.equal(memory.get('ecs.status.autoResume'), 'off');
  bar.stop();
});

test('a restart that fails stays explained after the next status check', async () => {
  const jobs = [job({ id: 'p', state: 'interrupted' })];
  let refuse = true;
  const bar = createStatusBar(
    {
      async libraryJobs() {
        return { jobs, nextCursor: null };
      },
      async rootSummaries() {
        return { items: [] };
      },
      async resumeLibraryJob() {
        if (refuse) throw new Error('disk busy');
        return { job: jobs[0] as LibraryJob };
      },
    } as never,
    { storage: { getItem: () => 'off', setItem: () => undefined } },
  );
  await bar.refresh();
  await bar.resume(jobs[0] as LibraryJob);
  assert.match(get(bar).restartFailure ?? '', /couldn't restart.*disk busy/);
  await bar.refresh();
  assert.match(get(bar).restartFailure ?? '', /disk busy/);
  refuse = false;
  await bar.resume(jobs[0] as LibraryJob);
  assert.equal(get(bar).restartFailure, null);
  bar.stop();
});

test('an automatic restart that fails is reported too', async () => {
  const jobs = [job({ id: 'p', state: 'interrupted' })];
  const bar = createStatusBar(
    {
      async libraryJobs() {
        return { jobs, nextCursor: null };
      },
      async rootSummaries() {
        return { items: [] };
      },
      async resumeLibraryJob() {
        throw new Error('disk busy');
      },
    } as never,
    { storage: { getItem: () => null, setItem: () => undefined } },
  );
  await bar.refresh();
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(get(bar).restartFailure ?? '', /on its own.*disk busy/);
  assert.deepEqual(get(bar).resumed, []);
  bar.stop();
});

test('a one-game lookup running beside a newer folder lookup for the same folder both show', () => {
  const summary = summarize(
    [
      job({ id: 'one-game', state: 'running', createdAt: ago(120_000), updatedAt: ago(10_000) }),
      job({ id: 'folder', state: 'queued', createdAt: ago(60_000), updatedAt: ago(60_000) }),
    ],
    [],
    NOW,
  );
  assert.deepEqual(
    summary.running.map((j) => j.id),
    ['folder', 'one-game'],
  );
});

test('a drive that goes offline as a same-named drive appears still gets its warning', async () => {
  let roots = [root('a', '/media/alice/Games/snes', true)];
  const bar = createStatusBar(
    {
      async libraryJobs() {
        return { jobs: [], nextCursor: null };
      },
      async rootSummaries() {
        return { items: roots };
      },
    } as never,
    { storage: { getItem: () => 'off', setItem: () => undefined } },
  );
  await bar.refresh();
  roots = [
    root('a', '/media/alice/Games/snes', false),
    root('b', '/run/media/alice/Games/gba', true),
  ];
  await bar.refresh();
  assert.deepEqual(get(bar).lost, ['/media/alice/Games']);
  bar.dismiss('/media/alice/Games');
  assert.deepEqual(get(bar).lost, []);
  bar.stop();
});
