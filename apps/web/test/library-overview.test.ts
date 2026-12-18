import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LibraryOverviewFolder } from '@ecs/client';
import {
  automaticText,
  checkedDate,
  coverage,
  folderActions,
  folderName,
  folderNames,
  folderStatus,
  matchesLookupId,
  missingCount,
  overviewTotals,
  reviewLookupId,
  runningLookup,
  stoppedLookupId,
  unavailableText,
} from '../src/lib/library-overview.js';

const folder = (patch: Partial<LibraryOverviewFolder> = {}): LibraryOverviewFolder => ({
  rootId: 'root',
  label: 'Games',
  libraryId: null,
  games: 10,
  withDetails: 8,
  withCover: 6,
  unavailable: 1,
  automatic: { state: 'none' },
  ...patch,
});

test('totals add every folder and missing counts the larger gap', () => {
  assert.deepEqual(
    overviewTotals([folder(), folder({ games: 5, withDetails: 5, withCover: 5, unavailable: 0 })]),
    {
      games: 15,
      withDetails: 13,
      withCover: 11,
      unavailable: 1,
    },
  );
  assert.equal(missingCount(folder()), 4);
  assert.equal(missingCount(folder({ withDetails: 12, withCover: 12 })), 0);
});

test('every automatic state has a plain sentence and never claims work that did not happen', () => {
  assert.equal(automaticText(true, folder({ games: 0 })), 'No indexed games yet.');
  assert.equal(automaticText(false, folder()), 'Automatic lookup is off.');
  assert.match(automaticText(true, folder({ automatic: { state: 'waiting' } })), /queued/);
  assert.match(
    automaticText(
      true,
      folder({ automatic: { state: 'queued', jobState: 'running', processed: 2, total: 5 } }),
    ),
    /2 of 5 checked/,
  );
  assert.match(
    automaticText(true, folder({ automatic: { state: 'queued', jobState: 'interrupted' } })),
    /Lookup stopped/,
  );
  assert.match(
    automaticText(true, folder({ automatic: { state: 'unchanged', providerFailures: 3 } })),
    /failed for 3 games/,
  );
  assert.match(
    automaticText(true, folder({ automatic: { state: 'unchanged' } })),
    /scheduled retry/,
  );
  assert.equal(
    automaticText(true, folder({ withDetails: 10, withCover: 10 })),
    'All games have details and a cover.',
  );
});

test('folder status is one short word with its tone', () => {
  const summary = (patch: Record<string, unknown> = {}) => ({
    online: true as boolean | null,
    scanState: 'idle',
    lastScanAt: '2026-12-17T10:00:00Z' as string | null,
    ...patch,
  });
  assert.deepEqual(folderStatus(true, folder(), summary({ online: false })), {
    label: 'Offline',
    tone: 'danger',
  });
  assert.deepEqual(folderStatus(true, folder(), summary({ scanState: 'pending' })), {
    label: 'Checking',
    tone: 'active',
  });
  assert.deepEqual(folderStatus(true, folder(), summary({ scanState: 'failed' })), {
    label: 'Check stopped',
    tone: 'danger',
  });
  assert.deepEqual(folderStatus(true, folder({ automatic: { jobState: 'running' } }), summary()), {
    label: 'Looking up',
    tone: 'active',
  });
  assert.deepEqual(folderStatus(true, folder({ automatic: { stoppedJobId: 'job' } }), summary()), {
    label: 'Needs review',
    tone: 'attention',
  });
  assert.deepEqual(
    folderStatus(
      true,
      folder({ automatic: { jobId: 'job', jobState: 'failed', state: 'unchanged' } }),
      summary(),
    ),
    { label: 'Needs review', tone: 'attention' },
  );
  assert.deepEqual(folderStatus(true, folder({ automatic: { review: 3 } }), summary()), {
    label: 'Needs review',
    tone: 'attention',
  });
  assert.deepEqual(folderStatus(true, folder({ automatic: { state: 'waiting' } }), summary()), {
    label: 'Queued',
    tone: 'neutral',
  });
  assert.deepEqual(folderStatus(true, folder({ withDetails: 10, withCover: 10 }), summary()), {
    label: 'Up to date',
    tone: 'positive',
  });
  assert.deepEqual(folderStatus(true, folder(), summary({ lastScanAt: null })), {
    label: 'Not checked',
    tone: 'neutral',
  });
  assert.deepEqual(folderStatus(true, folder(), undefined), {
    label: 'Missing details',
    tone: 'neutral',
  });
});

test('a checked folder with no games says so instead of asking for details', () => {
  const checked = {
    online: true as boolean | null,
    scanState: 'idle',
    lastScanAt: '2026-12-17T10:00:00Z' as string | null,
  };
  const empty = folder({ games: 0, withDetails: 0, withCover: 0, unavailable: 0 });
  assert.deepEqual(folderStatus(true, empty, checked), { label: 'No games', tone: 'neutral' });
  assert.deepEqual(folderStatus(false, empty, checked), { label: 'No games', tone: 'neutral' });
  assert.deepEqual(
    folderStatus(true, folder({ ...empty, automatic: { state: 'waiting' } }), checked),
    { label: 'No games', tone: 'neutral' },
  );
  // Never checked stays its own state, so an empty folder is not mistaken for one with no games.
  assert.deepEqual(folderStatus(true, empty, { ...checked, lastScanAt: null }), {
    label: 'Not checked',
    tone: 'neutral',
  });
  assert.deepEqual(folderStatus(true, empty, { ...checked, scanState: 'pending' }), {
    label: 'Checking',
    tone: 'active',
  });
});

test('a stopped lookup is one the server interrupted or the latest that failed', () => {
  assert.equal(
    stoppedLookupId(folder({ automatic: { stoppedJobId: 'stopped', jobId: 'last' } })),
    'stopped',
  );
  assert.equal(
    stoppedLookupId(folder({ automatic: { jobId: 'last', jobState: 'failed' } })),
    'last',
  );
  assert.equal(
    stoppedLookupId(folder({ automatic: { jobId: 'last', jobState: 'finished' } })),
    undefined,
  );
  assert.equal(stoppedLookupId(folder({ automatic: { jobState: 'failed' } })), undefined);
});

test('a lookup paused by a storage failure counts as stopped before the server records it', () => {
  const paused = folder({ automatic: { jobId: 'paused', jobState: 'interrupted' } });
  assert.equal(stoppedLookupId(paused), 'paused');
  assert.equal(reviewLookupId(paused), 'paused');
  assert.deepEqual(folderActions(paused, { scanState: 'idle' }), {
    primary: 'review',
    more: ['scan', 'match'],
  });
  assert.deepEqual(folderStatus(true, paused, undefined), {
    label: 'Needs review',
    tone: 'attention',
  });
});

test('each row leads with the work its status asks for and keeps the rest under More', () => {
  const idle = { scanState: 'idle' };
  const failed = { scanState: 'failed' };
  const done = { withDetails: 10, withCover: 10 };
  assert.deepEqual(folderActions(folder(done), idle), { primary: 'scan', more: [] });
  assert.deepEqual(folderActions(folder(), idle), { primary: 'match', more: ['scan'] });
  assert.deepEqual(folderActions(folder(), undefined), { primary: 'match', more: ['scan'] });
  assert.deepEqual(folderActions(folder(), failed), { primary: 'scan', more: ['match'] });
  assert.deepEqual(folderActions(folder({ automatic: { stoppedJobId: 'job' } }), idle), {
    primary: 'review',
    more: ['scan', 'match'],
  });
  // A failed file check and an interrupted lookup: the status says to check files again, so
  // checking files leads and the stopped lookup stays one step away.
  assert.deepEqual(folderActions(folder({ automatic: { stoppedJobId: 'job' } }), failed), {
    primary: 'scan',
    more: ['review', 'match'],
  });
  assert.deepEqual(folderActions(folder({ ...done, automatic: { stoppedJobId: 'job' } }), failed), {
    primary: 'scan',
    more: ['review'],
  });
  // A failed lookup has a job id but is not interrupted; it still leads with review and can be
  // started again from More.
  assert.deepEqual(
    folderActions(folder({ automatic: { jobId: 'job', jobState: 'failed' } }), idle),
    { primary: 'review', more: ['scan', 'match'] },
  );
});

test('a finished lookup with matches to review leads with Review and opens that lookup', () => {
  const idle = { scanState: 'idle' };
  const reviewed = folder({ automatic: { jobId: 'done', jobState: 'completed', review: 2 } });
  assert.equal(reviewLookupId(reviewed), 'done');
  assert.deepEqual(folderActions(reviewed, idle), { primary: 'review', more: ['scan', 'match'] });
  // A stopped lookup is the one to open even when another left matches to review; the newer
  // lookup's matches stay reachable by their own id.
  const both = folder({ automatic: { stoppedJobId: 'stopped', jobId: 'done', review: 2 } });
  assert.equal(reviewLookupId(both), 'stopped');
  assert.equal(matchesLookupId(both), 'done');
  // Nothing to review, or no lookup to open: no Review.
  assert.equal(reviewLookupId(folder({ automatic: { jobId: 'done', review: 0 } })), undefined);
  assert.equal(reviewLookupId(folder({ automatic: { review: 2 } })), undefined);
});

test('a file check date shows the year only when it is not this year', () => {
  const now = new Date(2026, 11, 18);
  const thisYear = checkedDate(new Date(2026, 2, 4).toISOString(), now);
  const lastYear = checkedDate(new Date(2025, 2, 4).toISOString(), now);
  assert.notEqual(thisYear, lastYear);
  assert.ok(!thisYear.includes('2026'));
  assert.ok(lastYear.includes('2025'));
});

test('coverage is a whole percent and never divides by zero', () => {
  assert.equal(coverage(44, 100), 44);
  assert.equal(coverage(1, 3), 33);
  assert.equal(coverage(0, 0), 0);
  assert.equal(coverage(5, 4), 100);
});

test('app container folder names read as their app', () => {
  assert.equal(folderName('iCloud~com~joemattiello~iCube'), 'iCloud › iCube');
  assert.equal(folderName('iCloud~org~provenance-emu~provenance'), 'iCloud › provenance');
  assert.equal(folderName('ROMS (Drobo)'), 'ROMS (Drobo)');
  assert.equal(folderName('a~b'), 'a~b');
});

test('a queued lookup says how many games it covers and what it waits for', () => {
  const queued = folder({
    rootId: 'b',
    automatic: { state: 'queued', jobState: 'queued', processed: 0, total: 54 },
  });
  const busy = folder({
    rootId: 'a',
    label: '/Volumes/Drobo/ROMs',
    automatic: { state: 'queued', jobState: 'running', processed: 3, total: 9 },
  });
  assert.equal(automaticText(true, queued), 'Lookup queued for 54 games.');
  assert.equal(runningLookup([busy, queued], 'b')?.rootId, 'a');
  assert.equal(runningLookup([busy, queued], 'a'), undefined);
  assert.equal(
    automaticText(true, queued, 'ROMs'),
    'Lookup queued for 54 games. Starts after ROMs finishes.',
  );
  // A folder waiting for its next lookup still holds the last one's total, which isn't news.
  const waiting = folder({
    automatic: { state: 'waiting', jobState: 'completed', processed: 54, total: 54 },
  });
  assert.equal(automaticText(true, waiting), 'Lookup queued.');
});

test('unavailable games point to the fix for an offline drive or undownloaded files', () => {
  assert.match(unavailableText(54, false), /^54 games are on a drive that's offline\. Connect it/);
  assert.match(unavailableText(1, true), /^1 game is offline or not downloaded yet/);
});

test('a folder name is never empty', () => {
  assert.equal(folderName('iCloud~com~maker~'), 'iCloud › maker');
  assert.equal(folderName('iCloud~com~maker~App~'), 'iCloud › App');
  assert.equal(folderName('iCloud~~~'), 'iCloud~~~');
  assert.equal(folderName('Games/'), 'Games/');
});

test('folders shown together keep distinct names', () => {
  assert.deepEqual(
    folderNames(['iCloud~com~alpha~Games', 'iCloud~com~beta~Games', 'iCloud~com~maker~iCube']),
    ['iCloud › alpha › Games', 'iCloud › beta › Games', 'iCloud › iCube'],
  );
  // Same app and maker under different prefixes: the full label tells them apart.
  assert.deepEqual(folderNames(['iCloud~com~maker~App', 'iCloud~org~maker~App']), [
    'iCloud~com~maker~App',
    'iCloud~org~maker~App',
  ]);
  assert.deepEqual(folderNames(['iCloud~com~maker~App', 'ROMS']), ['iCloud › App', 'ROMS']);
  // A shortened name that matches another folder's own label shows more of its own.
  assert.deepEqual(folderNames(['iCloud~com~maker~App', 'iCloud › App']), [
    'iCloud › maker › App',
    'iCloud › App',
  ]);
  assert.deepEqual(folderNames([]), []);
});
