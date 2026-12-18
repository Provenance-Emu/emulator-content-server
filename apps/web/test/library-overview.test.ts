import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LibraryOverviewFolder } from '@ecs/client';
import {
  automaticText,
  coverage,
  folderName,
  folderStatus,
  missingCount,
  overviewTotals,
  runningLookup,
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
});

test('unavailable games point to the fix for an offline drive or undownloaded files', () => {
  assert.match(unavailableText(54, false), /^54 games are on a drive that's offline\. Connect it/);
  assert.match(unavailableText(1, true), /^1 game is offline or not downloaded yet/);
});
