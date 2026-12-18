import type {
  ContentClient,
  LibraryJobItem,
  MatchingCandidate,
  MatchingOptions,
  SourceMatches,
  SourceMatchSelections,
} from '@ecs/client';
import { writable } from 'svelte/store';
import { matchSlot, roleOf } from './matching-slots.js';
import { explain } from './problems.js';

/**
 * Fast review: one row per game that needs a decision, with the best guess already loaded,
 * so the owner can accept, skip or pick another without opening each game.
 *
 * Accept only fills slots that are empty (details and the front cover), so undo can take
 * exactly those back out. Marking a game reviewed is held until the next action, so the last
 * action can be undone without leaving a reviewed flag behind.
 */

const CONFIDENCE_RANK: Record<string, number> = { checksum: 0, local: 1, name: 2 };
const rank = (c: MatchingCandidate) => CONFIDENCE_RANK[c.confidence] ?? 3;
const titleKey = (title: string) => title.trim().toLowerCase();

/** A choice the owner can take: one game title, its details and its cover. */
export interface ReviewChoice {
  title: string;
  confidence: MatchingCandidate['confidence'];
  metadata: MatchingCandidate | null;
  cover: MatchingCandidate | null;
  year: string | null;
  system: string | null;
}

/** Metadata candidates, best first, one per distinct title. */
export function choices(result: Pick<SourceMatches, 'candidates'>, limit = 9): ReviewChoice[] {
  const metadata = result.candidates
    .filter((c) => c.kind === 'metadata')
    .map((c, index) => ({ c, index }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.index - b.index)
    .map(({ c }) => c);
  const covers = result.candidates
    .filter((c) => c.kind === 'artwork' && roleOf(c) === 'front' && c.metadata.imageKind !== 'pdf')
    .map((c, index) => ({ c, index }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.index - b.index)
    .map(({ c }) => c);
  const seen = new Set<string>();
  const out: ReviewChoice[] = [];
  for (const candidate of metadata) {
    const key = titleKey(candidate.title);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: candidate.title,
      confidence: candidate.confidence,
      metadata: candidate,
      cover: covers.find((c) => titleKey(c.title) === key) ?? null,
      year: yearOf(candidate.metadata),
      system: text(candidate.metadata.systemShortName) || text(candidate.metadata.systemId) || null,
    });
    if (out.length >= limit) break;
  }
  // A lone cover with no details still makes a choice, so a cover-only review can be accepted.
  if (!out.length && covers[0]) {
    out.push({
      title: covers[0].title,
      confidence: covers[0].confidence,
      metadata: null,
      cover: covers[0],
      year: yearOf(covers[0].metadata),
      system: null,
    });
  }
  // A cover is only paired with the title it names, so accepting never saves another game's art.
  return out;
}

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

function yearOf(metadata: Record<string, unknown>): string | null {
  const value = text(metadata.year) || text(metadata.publishDate);
  const year = /\b(19|20)\d{2}\b/.exec(value)?.[0];
  return year ?? null;
}

/**
 * Sure enough to accept in bulk: the best choice and its cover were matched by checksum or a
 * local catalog, and no other title was matched as strongly.
 */
export function highConfidence(list: ReviewChoice[]): boolean {
  const [best, next] = list;
  if (!best || best.confidence === 'name') return false;
  // The cover is saved with the details, so a cover matched only by name needs a person too.
  if (best.cover && best.cover.confidence === 'name') return false;
  return (
    !next ||
    rank({ confidence: next.confidence } as MatchingCandidate) >
      rank({
        confidence: best.confidence,
      } as MatchingCandidate)
  );
}

/**
 * A disc, side or tape marker, bracketed or bare. "Part" and "Track" join a set only in brackets
 * or with "of N", since a bare "Part 2" is usually a separate game.
 */
const PART =
  /\s*(?:[([]\s*(?:disc|disk|cd|side|part|tape|track)\s*(?:[0-9]{1,2}|[a-d])(?:\s*of\s*[0-9]{1,2})?\s*[)\]]|\b(?:disc|disk|cd|side|tape)\s*(?:[0-9]{1,2}|[a-d])(?:\s*of\s*[0-9]{1,2})?\b|\b(?:part|track)\s*(?:[0-9]{1,2}|[a-d])\s*of\s*[0-9]{1,2}\b)/i;

/** The name a multi-part set shares: the file name without its disc, side or track marker. */
export function setName(name: string): string | null {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '');
  if (!PART.test(base)) return null;
  return base.replace(PART, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface ReviewRow {
  /** The first part's source id; the row's key. */
  id: string;
  name: string;
  items: LibraryJobItem[];
}

/** One row per game, with the parts of a multi-disc or multi-side set on one row. */
export function reviewRows(items: LibraryJobItem[], nameOf: (item: LibraryJobItem) => string) {
  const rows: ReviewRow[] = [];
  const sets = new Map<string, ReviewRow>();
  for (const item of items) {
    const name = nameOf(item);
    const key = setName(name);
    const existing = key ? sets.get(`${item.source?.rootId ?? ''}\u0000${key}`) : undefined;
    if (existing) {
      existing.items.push(item);
      continue;
    }
    const row = { id: item.sourceId, name, items: [item] };
    rows.push(row);
    if (key) sets.set(`${item.source?.rootId ?? ''}\u0000${key}`, row);
  }
  for (const row of rows) {
    if (row.items.length > 1) row.name = displaySetName(row.name);
  }
  return rows;
}

function displaySetName(name: string): string {
  return name
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(PART, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type Client = Pick<
  ContentClient,
  | 'sourceMatches'
  | 'sourceSelections'
  | 'saveSourceMatch'
  | 'removeSourceMatch'
  | 'matchingArtwork'
  | 'reviewLibraryJobItem'
>;

export interface Loaded {
  status: 'loading' | 'ready' | 'failed';
  result?: SourceMatches;
  selections?: SourceMatchSelections;
  choices: ReviewChoice[];
  failure?: string;
}

interface Action {
  kind: 'accept' | 'skip';
  rowIds: string[];
  /** Per source: the slots this action saved, so undo can remove them. */
  saved: { sourceId: string; slots: string[] }[];
  /** Sources this action will mark reviewed, so undo can take the marks back. */
  reviewed?: string[];
}

export interface FastReviewState {
  loaded: Record<string, Loaded>;
  covers: Record<string, string>;
  /** Rows taken out of the list, by row id. */
  done: Record<string, 'accepted' | 'skipped'>;
  busy: string | null;
  failure: string | null;
  last: Action | null;
}

export function createFastReview(
  client: Client,
  jobId: string,
  options: (item: LibraryJobItem) => MatchingOptions,
  hooks: { changed?: () => void } = {},
) {
  let state: FastReviewState = {
    loaded: {},
    covers: {},
    done: {},
    busy: null,
    failure: null,
    last: null,
  };
  const store = writable(state);
  const update = (patch: Partial<FastReviewState>) => {
    state = { ...state, ...patch };
    store.set(state);
  };
  const lifetime = new AbortController();
  const queue: LibraryJobItem[] = [];
  const queued = new Set<string>();
  let running = 0;
  /** The server runs at most two matching requests at once and refuses a third. */
  const LANES = 2;
  const BUSY_TRIES = 4;
  /** Reviewed marks waiting for the next action, so the last action can still be undone. */
  let pendingReviewed: string[] = [];

  function setLoaded(id: string, value: Loaded) {
    update({ loaded: { ...state.loaded, [id]: value } });
  }

  /** Asks for suggestions, waiting and asking again while matching is busy elsewhere. */
  async function suggestions(item: LibraryJobItem, signal?: AbortSignal) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await client.sourceMatches(
          item.sourceId,
          { ...options(item), autoSave: false },
          signal,
        );
      } catch (error) {
        const { status, retryAfterMs } = error as { status?: number; retryAfterMs?: number };
        if (status !== 429 || attempt >= BUSY_TRIES || signal?.aborted) throw error;
        await pause(Math.min(retryAfterMs ?? 500 * 2 ** (attempt - 1), 5_000), signal);
      }
    }
  }

  async function load(item: LibraryJobItem) {
    const id = item.sourceId;
    setLoaded(id, { status: 'loading', choices: [] });
    try {
      const [result, selections] = await Promise.all([
        suggestions(item, lifetime.signal),
        client.sourceSelections(id, lifetime.signal),
      ]);
      const list = choices(result);
      setLoaded(id, { status: 'ready', result, selections, choices: list });
      for (const choice of list.slice(0, 4)) if (choice.cover) void cover(id, result, choice.cover);
    } catch (error) {
      if (lifetime.signal.aborted) return;
      setLoaded(id, { status: 'failed', choices: [], failure: explain(error) });
    }
  }

  async function cover(sourceId: string, result: SourceMatches, candidate: MatchingCandidate) {
    if (state.covers[candidate.id]) return;
    try {
      const blob = await client.matchingArtwork(
        sourceId,
        result.requestId,
        candidate.id,
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      update({ covers: { ...state.covers, [candidate.id]: URL.createObjectURL(blob) } });
    } catch {
      // A missing preview leaves the row without a picture; the choice still works.
    }
  }

  function pump() {
    while (running < LANES && queue.length && !lifetime.signal.aborted) {
      const item = queue.shift();
      if (!item) break;
      running++;
      void load(item).finally(() => {
        running--;
        pump();
      });
    }
  }

  /** Starts loading suggestions for these games in the background, a few at a time. */
  function preload(items: LibraryJobItem[]) {
    for (const item of items) {
      if (queued.has(item.sourceId)) continue;
      queued.add(item.sourceId);
      queue.push(item);
    }
    pump();
  }

  /** Loads one game again, for a failed row or expired suggestions. */
  function retry(item: LibraryJobItem) {
    queued.add(item.sourceId);
    void load(item);
  }

  async function flushReviewed() {
    const ids = pendingReviewed;
    pendingReviewed = [];
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await client.reviewLibraryJobItem(jobId, id);
      } catch {
        failed.push(id);
      }
    }
    if (failed.length) {
      // Kept for the next try, so a game whose match was saved doesn't stay waiting for review.
      pendingReviewed = [...failed, ...pendingReviewed];
      update({
        failure: `Couldn't mark ${failed.length === 1 ? 'a game' : `${failed.length} games`} as reviewed. I'll try again with your next choice.`,
      });
    }
    if (ids.length > failed.length) hooks.changed?.();
  }

  /**
   * Saves one candidate, finding it again by title when the suggestions have expired. When the
   * game changed meanwhile and its slot is now filled, nothing is saved and `saved` is false.
   */
  async function saveOne(
    item: LibraryJobItem,
    candidate: MatchingCandidate,
    revision: number,
  ): Promise<{ selections: SourceMatchSelections; saved: boolean }> {
    const loaded = state.loaded[item.sourceId];
    const requestId = loaded?.result?.requestId ?? '';
    try {
      const selections = await client.saveSourceMatch(
        item.sourceId,
        requestId,
        candidate.id,
        revision,
      );
      return { selections, saved: true };
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 404 && status !== 409 && status !== 410) throw error;
      const result = await suggestions(item);
      const selections = await client.sourceSelections(item.sourceId);
      const slot = matchSlot(candidate);
      if (selections.matches.some((m) => matchSlot(m) === slot)) {
        setLoaded(item.sourceId, { status: 'ready', result, selections, choices: choices(result) });
        return { selections, saved: false };
      }
      const again = result.candidates.find(
        (c) =>
          c.kind === candidate.kind &&
          c.providerId === candidate.providerId &&
          titleKey(c.title) === titleKey(candidate.title) &&
          matchSlot(c) === matchSlot(candidate),
      );
      if (!again) throw error;
      setLoaded(item.sourceId, { status: 'ready', result, selections, choices: choices(result) });
      const next = await client.saveSourceMatch(
        item.sourceId,
        result.requestId,
        again.id,
        selections.revision,
      );
      return { selections: next, saved: true };
    }
  }

  /** The choice for one part of a set: the same title among its own suggestions. */
  function choiceFor(item: LibraryJobItem, title: string | null): ReviewChoice | null {
    const list = state.loaded[item.sourceId]?.choices ?? [];
    if (title === null) return list[0] ?? null;
    return list.find((choice) => titleKey(choice.title) === titleKey(title)) ?? null;
  }

  /**
   * Saves one row's choice into each part's empty slots, recording what it saved. Returns the
   * parts that were settled; a part whose suggestions haven't loaded, or don't include the
   * chosen title, is left out so it stays waiting for review.
   */
  async function acceptRow(row: ReviewRow, index: number, saved: Action['saved']) {
    const main = state.loaded[row.items[0]?.sourceId ?? '']?.choices[index];
    const title = main?.title ?? null;
    const settled: string[] = [];
    for (const item of row.items) {
      const choice = choiceFor(item, title);
      const loaded = state.loaded[item.sourceId];
      if (!choice || !loaded?.selections) continue;
      let selections = loaded.selections;
      const taken = new Set(selections.matches.map((m) => matchSlot(m)));
      const entry = { sourceId: item.sourceId, slots: [] as string[] };
      saved.push(entry);
      for (const candidate of [choice.metadata, choice.cover]) {
        if (!candidate || taken.has(matchSlot(candidate))) continue;
        const outcome = await saveOne(item, candidate, selections.revision);
        selections = outcome.selections;
        if (outcome.saved) entry.slots.push(matchSlot(candidate));
        setLoaded(item.sourceId, { ...(state.loaded[item.sourceId] as Loaded), selections });
      }
      settled.push(item.sourceId);
    }
    return settled;
  }

  /**
   * Accepts rows in order, each with its chosen title (the best one unless an index is given).
   * The whole batch is one action, so undo takes all of it back.
   */
  function acceptMany(rows: { row: ReviewRow; index?: number }[]) {
    if (state.busy || !rows.length) return Promise.resolve();
    return track(acceptRows(rows));
  }

  async function acceptRows(rows: { row: ReviewRow; index?: number }[]) {
    update({ busy: rows[0]?.row.id ?? null, failure: null });
    await flushReviewed();
    const saved: Action['saved'] = [];
    /** Rows whose parts were all settled, and the rows the action touched. */
    const accepted: string[] = [];
    const touched: string[] = [];
    const settled: string[] = [];
    let leftOver = 0;
    try {
      for (const { row, index = 0 } of rows) {
        update({ busy: row.id });
        const parts = await acceptRow(row, index, saved);
        touched.push(row.id);
        settled.push(...parts);
        if (parts.length === row.items.length) accepted.push(row.id);
        else leftOver += row.items.length - parts.length;
      }
    } catch (error) {
      // Take back what the failed row saved; rows before it stay accepted and can be undone.
      const done = new Set(
        rows.slice(0, touched.length).flatMap(({ row }) => row.items.map((i) => i.sourceId)),
      );
      const partial = saved.filter((entry) => !done.has(entry.sourceId));
      const rolledBack = await removeSaved(partial).then(
        () => true,
        () => false,
      );
      // A slot the rollback couldn't remove stays recorded, so Undo can take it out later.
      saved.splice(
        0,
        saved.length,
        ...saved.filter((entry) => done.has(entry.sourceId) || entry.slots.length),
      );
      update({
        failure: rolledBack
          ? explain(error)
          : `${explain(error)} Part of it was saved and couldn't be taken back. Use Undo to try again.`,
      });
    }
    const failedRow = rows[touched.length]?.row;
    const leftBehind = saved.some(
      (entry) => entry.slots.length && failedRow?.items.some((i) => i.sourceId === entry.sourceId),
    );
    if (touched.length || leftBehind) {
      pendingReviewed = [...pendingReviewed, ...settled];
      const done = { ...state.done };
      for (const id of accepted) done[id] = 'accepted';
      const rowIds = touched.length ? touched : [failedRow?.id ?? ''];
      update({ done, last: { kind: 'accept', rowIds, saved, reviewed: settled } });
      if (leftOver)
        update({
          failure: `${leftOver === 1 ? 'One disc has' : `${leftOver} discs have`} no suggestion for that title yet, so ${leftOver === 1 ? 'it stays' : 'they stay'} in the list. Open details to finish ${leftOver === 1 ? 'it' : 'them'}.`,
        });
      hooks.changed?.();
    }
    update({ busy: null });
  }

  function accept(row: ReviewRow, index = 0) {
    return acceptMany([{ row, index }]);
  }

  async function skip(row: ReviewRow) {
    if (state.busy) return;
    // Hold busy while the earlier reviewed marks go out, so an accept can't slip in and lose its undo.
    update({ busy: row.id });
    try {
      await track(flushReviewed());
      update({
        done: { ...state.done, [row.id]: 'skipped' },
        last: { kind: 'skip', rowIds: [row.id], saved: [] },
      });
    } finally {
      update({ busy: null });
    }
  }

  /** Removes the recorded slots, forgetting each one once it's gone so a retry does the rest. */
  async function removeSaved(saved: Action['saved']) {
    for (const entry of saved) {
      const { sourceId } = entry;
      let selections =
        state.loaded[sourceId]?.selections ?? (await client.sourceSelections(sourceId));
      while (entry.slots.length) {
        const slot = entry.slots[0] as string;
        const [kind, role] = slot.split(':');
        selections = await client.removeSourceMatch(
          sourceId,
          kind ?? slot,
          selections.revision,
          undefined,
          role,
        );
        entry.slots.shift();
        const loaded = state.loaded[sourceId];
        if (loaded) setLoaded(sourceId, { ...loaded, selections });
      }
    }
  }

  /** Takes back the last accept or skip and puts its row back in the list. */
  async function undo() {
    const last = state.last;
    if (!last || state.busy) return;
    await track(undoLast(last));
  }

  async function undoLast(last: Action) {
    update({ busy: last.rowIds[0] ?? null, failure: null });
    try {
      if (last.kind === 'accept') {
        const taken = new Set(last.reviewed ?? []);
        pendingReviewed = pendingReviewed.filter((id) => !taken.has(id));
        await removeSaved(last.saved);
        hooks.changed?.();
      }
      const done = { ...state.done };
      for (const id of last.rowIds) delete done[id];
      update({ done, last: null });
    } catch (error) {
      update({ failure: explain(error) });
    } finally {
      update({ busy: null });
    }
  }

  /** The action in progress, so finishing waits for it to add its reviewed marks. */
  let working: Promise<unknown> = Promise.resolve();
  function track<T>(promise: Promise<T>) {
    working = promise.catch(() => undefined);
    return promise;
  }
  let finishing: Promise<void> | null = null;
  /**
   * Waits for the action in progress, sends the held reviewed marks and ends undo, since the
   * marks can't be taken back once sent. Callers at the same moment share one run.
   */
  function finish() {
    finishing ??= (async () => {
      await working;
      // Undo ends before the marks go out, so it can't remove a match the server just marked reviewed.
      if (state.last) update({ last: null });
      await flushReviewed();
    })().finally(() => {
      finishing = null;
    });
    return finishing;
  }

  return {
    subscribe: store.subscribe,
    preload,
    retry,
    accept,
    acceptMany,
    skip,
    undo,
    /** Commits the held reviewed marks and ends undo; call when leaving the review. */
    finish,
    dispose() {
      lifetime.abort();
      // Waits for a save in progress, so the games it settles still get their reviewed marks.
      void finish();
      for (const url of Object.values(state.covers)) URL.revokeObjectURL(url);
    },
  };
}
export type FastReviewController = ReturnType<typeof createFastReview>;

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}
