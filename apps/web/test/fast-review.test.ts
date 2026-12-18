import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  LibraryJobItem,
  MatchingCandidate,
  SavedSourceMatch,
  SourceMatches,
  SourceMatchSelections,
} from '@ecs/client';
import { get } from 'svelte/store';
import {
  choices,
  createFastReview,
  highConfidence,
  type ReviewChoice,
  reviewRows,
  setName,
} from '../src/lib/fast-review.js';

const candidate = (patch: Partial<MatchingCandidate>): MatchingCandidate => ({
  id: patch.id ?? Math.random().toString(36).slice(2),
  providerId: 'org.ecs.catalog',
  kind: 'metadata',
  title: 'Pitfall!',
  confidence: 'name',
  metadata: {},
  ...patch,
});

test('choices rank by confidence, keep one per title, and pair each with its own cover', () => {
  const list = choices({
    candidates: [
      candidate({ id: 'm1', title: 'Pitfall II', confidence: 'name', metadata: { year: '1984' } }),
      candidate({
        id: 'm2',
        title: 'Pitfall!',
        confidence: 'checksum',
        metadata: { publishDate: '1982-04-20', systemShortName: 'A2600' },
      }),
      candidate({ id: 'm3', title: 'pitfall!', confidence: 'name' }),
      candidate({
        id: 'a1',
        kind: 'artwork',
        title: 'Pitfall II',
        metadata: { artworkRole: 'front' },
      }),
      candidate({
        id: 'a2',
        kind: 'artwork',
        title: 'Pitfall!',
        metadata: { artworkRole: 'back' },
      }),
      candidate({ id: 'a3', kind: 'artwork', title: 'Pitfall!', confidence: 'checksum' }),
    ],
  });
  assert.deepEqual(
    list.map((c) => [c.title, c.confidence, c.cover?.id, c.year, c.system]),
    [
      ['Pitfall!', 'checksum', 'a3', '1982', 'A2600'],
      ['Pitfall II', 'name', 'a1', '1984', null],
    ],
  );
  assert.equal(highConfidence(list), true);
  assert.equal(highConfidence(list.slice(1)), false, 'a filename match is never bulk-accepted');
  assert.equal(
    highConfidence([
      list[0] as ReviewChoice,
      { ...(list[1] as ReviewChoice), confidence: 'checksum' },
    ]),
    false,
    'two equally strong titles need a person',
  );
});

test('a cover-only review still offers one choice', () => {
  const list = choices({
    candidates: [candidate({ id: 'a1', kind: 'artwork', title: 'Combat', confidence: 'local' })],
  });
  assert.equal(list.length, 1);
  assert.equal(list[0]?.metadata, null);
  assert.equal(list[0]?.cover?.id, 'a1');
});

test('the parts of a set share one row; other games keep their own', () => {
  assert.equal(setName('Final Fantasy VII (USA) (Disc 1).chd'), 'final fantasy vii (usa)');
  assert.equal(setName('Final Fantasy VII (USA) (Disc 2 of 3).chd'), 'final fantasy vii (usa)');
  assert.equal(setName('Pitfall! (USA).a26'), null);
  const item = (sourceId: string, name: string): LibraryJobItem => ({
    sourceId,
    status: 'review',
    saved: 0,
    suggestions: 1,
    error: null,
    source: { id: sourceId, rootId: 'r', name } as LibraryJobItem['source'],
  });
  const rows = reviewRows(
    [
      item('a', 'Final Fantasy VII (USA) (Disc 1).chd'),
      item('b', 'Pitfall! (USA).a26'),
      item('c', 'Final Fantasy VII (USA) (Disc 2).chd'),
      item('d', 'Final Fantasy VII (USA) (Disc 3).chd'),
    ],
    (i) => i.source?.name ?? '',
  );
  assert.deepEqual(
    rows.map((r) => [r.id, r.name, r.items.map((i) => i.sourceId)]),
    [
      ['a', 'Final Fantasy VII (USA)', ['a', 'c', 'd']],
      ['b', 'Pitfall! (USA).a26', ['b']],
    ],
  );
});

function fakeClient(saved: SavedSourceMatch[] = []) {
  const calls: string[] = [];
  const all: Record<string, SourceMatchSelections> = {};
  const sel = (id: string) => {
    all[id] ??= { sourceId: id, revision: 1, matches: id === 's1' ? saved : [] };
    return all[id];
  };
  const result: SourceMatches = {
    sourceId: 's1',
    requestId: 'req',
    candidates: [
      candidate({ id: 'm1', title: 'Pitfall!', confidence: 'checksum' }),
      candidate({ id: 'm2', title: 'Pitfall II' }),
      candidate({ id: 'a1', kind: 'artwork', title: 'Pitfall!' }),
    ],
    plugins: [],
    problems: [],
  } as unknown as SourceMatches;
  const client = {
    async sourceMatches() {
      return result;
    },
    async sourceSelections(id: string) {
      return sel(id);
    },
    async saveSourceMatch(id: string, _req: string, candidateId: string, revision: number) {
      const selections = sel(id);
      assert.equal(revision, selections.revision);
      calls.push(`save ${id === 's1' ? '' : `${id} `}${candidateId}`);
      const c = result.candidates.find((x) => x.id === candidateId) as MatchingCandidate;
      all[id] = {
        ...selections,
        revision: selections.revision + 1,
        matches: [
          ...selections.matches,
          { ...c, artworkRole: c.kind === 'artwork' ? 'front' : undefined } as SavedSourceMatch,
        ],
      };
      return all[id];
    },
    async removeSourceMatch(
      id: string,
      kind: string,
      revision: number,
      _s?: AbortSignal,
      role?: string,
    ) {
      const selections = sel(id);
      assert.equal(revision, selections.revision);
      calls.push(`remove ${id === 's1' ? '' : `${id} `}${kind}${role ? `:${role}` : ''}`);
      all[id] = {
        ...selections,
        revision: selections.revision + 1,
        matches: selections.matches.filter((m) => m.kind !== kind),
      };
      return all[id];
    },
    async matchingArtwork() {
      return new Blob([new Uint8Array([1])], { type: 'image/png' });
    },
    async reviewLibraryJobItem(_job: string, sourceId: string) {
      calls.push(`reviewed ${sourceId}`);
      return {} as never;
    },
  };
  return { client, calls };
}

const item: LibraryJobItem = {
  sourceId: 's1',
  status: 'review',
  saved: 0,
  suggestions: 3,
  error: null,
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('accept fills the empty slots, holds the reviewed mark, and undo takes it all back', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({ online: true }));
  review.preload([item]);
  await settle();
  await settle();
  assert.equal(get(review).loaded.s1?.status, 'ready');
  const row = { id: 's1', name: 'Pitfall!', items: [item] };
  await review.accept(row);
  assert.deepEqual(calls, ['save m1', 'save a1']);
  assert.equal(get(review).done.s1, 'accepted');
  await review.undo();
  assert.deepEqual(calls, ['save m1', 'save a1', 'remove metadata', 'remove artwork:front']);
  assert.equal(get(review).done.s1, undefined);
  assert.equal(get(review).last, null);

  // Picking the second choice saves that title; the next action sends the reviewed mark.
  await review.accept(row, 1);
  assert.equal(calls.at(-1), 'save m2');
  await review.skip({ id: 'other', name: 'Other', items: [] });
  assert.equal(calls.at(-1), 'reviewed s1');
  review.dispose();
});

test('accept never replaces a slot that already has a saved match', async () => {
  const { client, calls } = fakeClient([
    { kind: 'metadata', title: 'Kept', providerId: 'manual' } as SavedSourceMatch,
  ]);
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  assert.deepEqual(calls, ['save a1']);
  review.dispose();
});

test('a batch accept is one action, and undo takes the whole batch back', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  const other: LibraryJobItem = { ...item, sourceId: 's2' };
  review.preload([item, other]);
  await settle();
  await settle();
  await review.acceptMany([
    { row: { id: 's1', name: 'A', items: [item] } },
    { row: { id: 's2', name: 'B', items: [other] } },
  ]);
  assert.deepEqual(get(review).done, { s1: 'accepted', s2: 'accepted' });
  assert.deepEqual(get(review).last?.rowIds, ['s1', 's2']);
  await review.undo();
  assert.deepEqual(get(review).done, {});
  assert.deepEqual(calls.slice(-4), [
    'remove metadata',
    'remove artwork:front',
    'remove s2 metadata',
    'remove s2 artwork:front',
  ]);
  review.dispose();
});

test('a lone title never takes a cover that names another game', () => {
  const list = choices({
    candidates: [
      candidate({ id: 'm1', title: 'Combat', confidence: 'checksum' }),
      candidate({ id: 'a1', kind: 'artwork', title: 'Air-Sea Battle', confidence: 'checksum' }),
    ],
  });
  assert.equal(list.length, 1);
  assert.equal(list[0]?.cover, null);
});

test('a sure title with a cover matched only by name is not accepted in bulk', () => {
  const list = choices({
    candidates: [
      candidate({ id: 'm1', title: 'Combat', confidence: 'checksum' }),
      candidate({ id: 'a1', kind: 'artwork', title: 'Combat', confidence: 'name' }),
    ],
  });
  assert.equal(highConfidence(list), false);
});

test('suggestions load two at a time and wait when matching is busy', async () => {
  const { client } = fakeClient();
  let active = 0;
  let most = 0;
  let refused = 0;
  const base = client.sourceMatches;
  client.sourceMatches = async () => {
    if (refused === 0) {
      refused++;
      throw Object.assign(new Error('busy'), { status: 429, retryAfterMs: 1 });
    }
    active++;
    most = Math.max(most, active);
    await settle();
    active--;
    return base();
  };
  const review = createFastReview(client as never, 'job', () => ({}));
  const items = ['s1', 's2', 's3', 's4'].map((sourceId) => ({ ...item, sourceId }));
  review.preload(items);
  for (
    let i = 0;
    i < 20 && items.some((x) => get(review).loaded[x.sourceId]?.status !== 'ready');
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(most, 2);
  assert.ok(items.every((x) => get(review).loaded[x.sourceId]?.status === 'ready'));
  review.dispose();
});

test('after a conflict, accept leaves a slot alone that someone else filled meanwhile', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  const save = client.saveSourceMatch;
  let first = true;
  client.saveSourceMatch = async (id, req, candidateId, revision) => {
    if (first) {
      first = false;
      // Another window saves details first.
      await save(id, req, 'm2', revision);
      throw Object.assign(new Error('conflict'), { status: 409 });
    }
    return save(id, req, candidateId, revision);
  };
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  assert.deepEqual(calls, ['save m2', 'save a1']);
  await review.undo();
  assert.deepEqual(calls.slice(2), ['remove artwork:front'], 'undo leaves the other save in place');
  review.dispose();
});

test('a disc with no suggestion for the chosen title stays waiting for review', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  const disc2: LibraryJobItem = { ...item, sourceId: 's2' };
  review.preload([item]);
  await settle();
  await settle();
  const row = { id: 's1', name: 'Pitfall!', items: [item, disc2] };
  await review.accept(row);
  assert.equal(get(review).done.s1, undefined, 'the row stays in the list');
  assert.match(get(review).failure ?? '', /One disc/);
  await review.finish();
  assert.ok(calls.includes('reviewed s1'));
  assert.ok(!calls.includes('reviewed s2'));
  review.dispose();
});

test('finishing sends the held marks, waits for a save in progress, and ends undo', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  const accepting = review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  const finished = review.finish();
  await Promise.all([accepting, finished]);
  assert.equal(calls.at(-1), 'reviewed s1');
  assert.equal(get(review).last, null);
  review.dispose();
});

test('a reviewed mark that fails is kept and sent again', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  const mark = client.reviewLibraryJobItem;
  client.reviewLibraryJobItem = async () => {
    throw new Error('offline');
  };
  await review.finish();
  assert.match(get(review).failure ?? '', /reviewed/);
  client.reviewLibraryJobItem = mark;
  await review.finish();
  assert.equal(calls.at(-1), 'reviewed s1');
  review.dispose();
});

test('an undo that fails partway can be tried again and finishes the rest', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  const remove = client.removeSourceMatch;
  client.removeSourceMatch = async (id, kind, revision, signal, role) => {
    if (kind === 'artwork') throw new Error('offline');
    return remove(id, kind, revision, signal, role);
  };
  await review.undo();
  assert.ok(get(review).last, 'undo is still offered');
  client.removeSourceMatch = remove;
  await review.undo();
  assert.deepEqual(calls.slice(2), ['remove metadata', 'remove artwork:front']);
  assert.equal(get(review).last, null);
  review.dispose();
});

test('an accept made while a skip is still sending reviewed marks is refused, so the undo stays right', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  const mark = client.reviewLibraryJobItem;
  let release = () => {};
  client.reviewLibraryJobItem = async (job, sourceId) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return mark(job, sourceId);
  };
  const skipping = review.skip({ id: 'other', name: 'Other', items: [] });
  await settle();
  assert.equal(get(review).busy, 'other');
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  release();
  await skipping;
  assert.deepEqual(calls, ['save m1', 'save a1', 'reviewed s1']);
  assert.deepEqual(get(review).last, { kind: 'skip', rowIds: ['other'], saved: [] });
  assert.equal(get(review).busy, null);
  review.dispose();
});

test('numbered game titles stay separate games; only disc and side markers join a set', () => {
  assert.equal(setName('The Last of Us Part 1.chd'), null);
  assert.equal(setName('Discbound Rally (USA).chd'), null);
  assert.equal(setName('Shenmue (Part 1 of 2).zip'), 'shenmue');
  assert.equal(setName('Riven (Track 2).bin'), 'riven');
  const item = (sourceId: string, name: string): LibraryJobItem => ({
    sourceId,
    status: 'review',
    saved: 0,
    suggestions: 1,
    error: null,
    source: { id: sourceId, rootId: 'r', name } as LibraryJobItem['source'],
  });
  const rows = reviewRows(
    [item('a', 'The Last of Us Part 1.chd'), item('b', 'The Last of Us Part 2.chd')],
    (i) => i.source?.name ?? '',
  );
  assert.deepEqual(
    rows.map((r) => r.items.map((i) => i.sourceId)),
    [['a'], ['b']],
  );
});

test('an undo made while finishing sends the reviewed mark is refused, so no saved game loses its match', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  const mark = client.reviewLibraryJobItem;
  let release = () => {};
  client.reviewLibraryJobItem = async (job, sourceId) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return mark(job, sourceId);
  };
  const finishing = review.finish();
  await settle();
  await review.undo();
  release();
  await finishing;
  assert.deepEqual(calls, ['save m1', 'save a1', 'reviewed s1']);
  assert.equal(get(review).done.s1, 'accepted');
  assert.equal(get(review).last, null);
  review.dispose();
});

test('leaving the review during a save still sends that game its reviewed mark', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  const save = client.saveSourceMatch;
  let release = () => {};
  let hold = true;
  client.saveSourceMatch = async (id, req, candidateId, revision) => {
    if (hold) {
      hold = false;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return save(id, req, candidateId, revision);
  };
  const accepting = review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  await settle();
  review.dispose();
  release();
  await accepting;
  for (let i = 0; i < 5; i++) await settle();
  assert.deepEqual(calls, ['save m1', 'save a1', 'reviewed s1']);
});

test('a slot that a failed accept could not take back stays in undo', async () => {
  const { client, calls } = fakeClient();
  const review = createFastReview(client as never, 'job', () => ({}));
  review.preload([item]);
  await settle();
  await settle();
  const save = client.saveSourceMatch;
  client.saveSourceMatch = async (id, req, candidateId, revision) => {
    if (candidateId === 'a1') throw Object.assign(new Error('server'), { status: 500 });
    return save(id, req, candidateId, revision);
  };
  const remove = client.removeSourceMatch;
  let offline = true;
  client.removeSourceMatch = async (id, kind, revision, signal, role) => {
    if (offline) throw new Error('offline');
    return remove(id, kind, revision, signal, role);
  };
  await review.accept({ id: 's1', name: 'Pitfall!', items: [item] });
  assert.equal(get(review).done.s1, undefined);
  assert.match(get(review).failure ?? '', /Undo/);
  assert.deepEqual(get(review).last?.saved, [{ sourceId: 's1', slots: ['metadata'] }]);
  offline = false;
  await review.undo();
  assert.equal(calls.at(-1), 'remove metadata');
  assert.equal(get(review).last, null);
  assert.ok(!calls.includes('reviewed s1'));
  review.dispose();
});
