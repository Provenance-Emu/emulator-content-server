import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContentRootSummary, LibraryJob } from '@ecs/client';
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

test('the summary counts only the newest run for each folder', () => {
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
  assert.equal(summary.review, 17, 'the superseded run and the running run are left out');
  assert.equal(summary.reviewJobId, 'lib');
  assert.deepEqual(summary.running.map((j) => j.id).sort(), ['busy', 'scan']);
  assert.deepEqual(summary.stalled, []);
});

test('a paused run or one that stopped moving is stuck', () => {
  const summary = summarize(
    [
      job({ id: 'paused', state: 'interrupted' }),
      job({ id: 'quiet', kind: 'scan', state: 'running', updatedAt: ago(STALL_MS + 1) }),
      job({
        id: 'replaced',
        scope: { rootId: 'r9' },
        state: 'interrupted',
        createdAt: ago(9_000_000),
      }),
      job({ id: 'rerun', scope: { rootId: 'r9' }, createdAt: ago(1_000) }),
    ],
    [],
    NOW,
  );
  assert.deepEqual(summary.stalled.map((j) => j.id).sort(), ['paused', 'quiet']);
  assert.deepEqual(summary.running, []);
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
      async cancelLibraryJob() {
        throw new Error('not stuck');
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
      async cancelLibraryJob(id: string) {
        calls.push(`cancel ${id}`);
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
  assert.deepEqual(get(bar).lost, ['Drobo']);
  roots = [root('a', '/Volumes/Drobo/ROMs', true)];
  await bar.refresh();
  assert.deepEqual(get(bar).lost, [], 'the warning clears when the drive is back');

  bar.setAutoResume(false);
  assert.equal(memory.get('ecs.status.autoResume'), 'off');
  bar.stop();
});
