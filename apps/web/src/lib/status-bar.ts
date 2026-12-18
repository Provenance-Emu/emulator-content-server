import type { ContentClient, ContentRootSummary, LibraryJob } from '@ecs/client';
import { ContentError } from '@ecs/client';
import { writable } from 'svelte/store';
import { explain } from './problems.js';

/**
 * The status bar: what the server is doing, what is stuck, what waits for a decision and which
 * drives are connected, read every few seconds while the page is open.
 */

/**
 * A running job that has not moved for this long gets a note. It isn't treated as stopped: one
 * folder scan or one lookup can take longer than this and still be healthy.
 */
export const STALL_MS = 10 * 60_000;
const POLL_MS = 15_000;
/** Jobs read per page, and the most pages read, so older folders aren't lost behind new runs. */
const JOB_PAGE = 50;
const JOB_PAGES = 4;
const AUTO_RESUME_KEY = 'ecs.status.autoResume';

export interface Volume {
  /**
   * The drive's name, or "This computer" for folders on the system drive. Two drives with the
   * same name get their owner or server added, so each shows on its own.
   */
  name: string;
  folders: ContentRootSummary[];
  online: boolean;
}

export interface StatusSummary {
  running: LibraryJob[];
  /** Running jobs that haven't reported progress for a while; still running, not stopped. */
  quiet: string[];
  /** Paused runs, which can be restarted. */
  stalled: LibraryJob[];
  /** Games waiting for a decision across every finished look-up the server still keeps. */
  review: number;
  /** The run to open for review: the one with the most games waiting. */
  reviewJobId: string | null;
  volumes: Volume[];
}

const scopeKey = (job: LibraryJob) =>
  `${job.kind}:${job.scope.rootId ?? ''}:${job.scope.libraryId ?? ''}:${job.scope.unassigned ? 1 : 0}`;
const time = (iso: string) => {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? 0 : at;
};

/**
 * The drive a server folder lives on, from its path: a key that tells drives apart, the name
 * to show, and the user or server it belongs to when the path says.
 */
export function volumeOf(
  path: string,
  medium?: string | null,
): { key: string; name: string; owner: string | null } {
  const mac = /^\/Volumes\/([^/]+)/.exec(path);
  if (mac?.[1]) return { key: mac[0], name: mac[1], owner: null };
  const media = /^\/(?:media|run\/media)\/([^/]+)\/([^/]+)/.exec(path);
  if (media?.[1] && media[2]) return { key: media[0], name: media[2], owner: media[1] };
  const mnt = /^\/mnt\/([^/]+)/.exec(path);
  if (mnt?.[1]) return { key: mnt[0], name: mnt[1], owner: null };
  const windows = /^([A-Za-z]):[\\/]/.exec(path);
  if (windows?.[1] && windows[1].toUpperCase() !== 'C') {
    const name = `${windows[1].toUpperCase()}:`;
    return { key: name, name, owner: null };
  }
  const share = /^\\\\([^\\]+)\\([^\\]+)/.exec(path);
  if (share?.[1] && share[2])
    return {
      key: `\\\\${share[1].toLowerCase()}\\${share[2].toLowerCase()}`,
      name: share[2],
      owner: share[1],
    };
  // A network share mounted somewhere unusual is its own drive, so it can't hide behind local folders.
  if (medium === 'network') {
    const trimmed = path.replace(/[\\/]+$/, '');
    const name = trimmed.split(/[\\/]/).pop() || trimmed;
    return { key: `network:${trimmed}`, name, owner: null };
  }
  return { key: '', name: 'This computer', owner: null };
}

/** The name of the drive a server folder lives on. */
export function volumeName(path: string): string {
  return volumeOf(path).name;
}

export function summarize(
  jobs: LibraryJob[],
  roots: ContentRootSummary[],
  now = Date.now(),
): StatusSummary {
  // For running and stopped work, only the newest run for each kind and scope counts; an older
  // run was superseded.
  const latest = new Map<string, LibraryJob>();
  for (const job of jobs) {
    const key = scopeKey(job);
    const seen = latest.get(key);
    if (!seen || time(job.createdAt) > time(seen.createdAt)) latest.set(key, job);
  }
  const current = [...latest.values()].sort((a, b) => time(b.createdAt) - time(a.createdAt));
  const running = current.filter((job) => job.state === 'running' || job.state === 'queued');
  const quiet = running
    .filter((job) => job.state === 'running' && now - time(job.updatedAt) > STALL_MS)
    .map((job) => job.id);
  // Every paused run counts. The server keeps a paused folder run until it is resumed or
  // cancelled, and a newer one-game lookup for the same folder doesn't replace it.
  const stalled = jobs
    .filter((job) => job.state === 'interrupted')
    .sort((a, b) => time(b.createdAt) - time(a.createdAt));
  // Every finished look-up keeps its own games waiting until they're decided in that run, so
  // each run counts, including earlier runs and automatic batches for the same folder.
  let review = 0;
  let reviewJob: LibraryJob | null = null;
  for (const job of jobs) {
    if (
      job.kind !== 'match' ||
      job.state === 'running' ||
      job.state === 'queued' ||
      job.review <= 0
    )
      continue;
    review += job.review;
    if (!reviewJob || job.review > reviewJob.review) reviewJob = job;
  }
  const byKey = new Map<string, Volume & { owner: string | null; key: string }>();
  for (const root of roots) {
    const { key, name, owner } = volumeOf(root.root.path, root.medium);
    const volume = byKey.get(key) ?? { key, name, owner, folders: [], online: true };
    volume.folders.push(root);
    // A drive is offline when every folder on it is; unknown counts as online.
    volume.online = volume.folders.some((folder) => folder.online !== false);
    byKey.set(key, volume);
  }
  const count = (names: string[]) => {
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  const drives = [...byKey.values()];
  const named = count(drives.map((volume) => volume.name));
  const withOwner = drives.map(({ key, name, owner }) =>
    (named.get(name) ?? 0) > 1 ? `${name} (${owner ?? key})` : name,
  );
  // Two drives can still share a name and owner, such as /media/alice/Games and
  // /run/media/alice/Games; their mount paths tell them apart.
  const stillShared = count(withOwner);
  const volumes: Volume[] = drives.map(({ key, name, folders, online }, index) => {
    const shown = withOwner[index] as string;
    return {
      name: (stillShared.get(shown) ?? 0) > 1 ? `${name} (${key})` : shown,
      folders,
      online,
    };
  });
  volumes.sort((a, b) => Number(a.online) - Number(b.online) || a.name.localeCompare(b.name));
  return { running, quiet, stalled, review, reviewJobId: reviewJob?.id ?? null, volumes };
}

/** Asks the scans page to open quick review for this run. */
export const reviewRequest = writable<string | null>(null);

type Client = Pick<ContentClient, 'libraryJobs' | 'rootSummaries' | 'resumeLibraryJob'>;

export interface StatusBarState {
  summary: StatusSummary | null;
  /** Drives that went offline while this page was open; cleared when they come back. */
  lost: string[];
  autoResume: boolean;
  resumed: string[];
  busy: string | null;
  /** Why the last status check failed; cleared by the next one that works. */
  failure: string | null;
  /** Why the last restart failed, kept across status checks until a restart works. */
  restartFailure: string | null;
}

export function createStatusBar(
  client: Client,
  hooks: {
    rejected?: (status: 401 | 403) => void;
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
  } = {},
) {
  const storage = hooks.storage ?? browserStorage();
  let state: StatusBarState = {
    summary: null,
    lost: [],
    autoResume: readSetting(storage) !== 'off',
    resumed: [],
    busy: null,
    failure: null,
    restartFailure: null,
  };
  const store = writable(state);
  const update = (patch: Partial<StatusBarState>) => {
    state = { ...state, ...patch };
    store.set(state);
  };
  let live = true;
  let loading = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Resumed once per page visit at most, so a job that keeps stopping doesn't loop. */
  const tried = new Set<string>();

  async function load() {
    if (!live || loading) return;
    loading = true;
    try {
      const [jobs, roots] = await Promise.all([recentJobs(), client.rootSummaries()]);
      if (!live) return;
      const summary = summarize(jobs, roots.items);
      const before = state.summary?.volumes ?? [];
      const wasOnline = new Set(before.filter((v) => v.online).map((v) => v.name));
      const offline = new Set(summary.volumes.filter((v) => !v.online).map((v) => v.name));
      const lost = [
        ...state.lost.filter((name) => offline.has(name)),
        ...[...offline].filter((name) => wasOnline.has(name) && !state.lost.includes(name)),
      ];
      update({ summary, lost, failure: null });
      // One restart at a time: resume() refuses while busy, and it loads again when done, which
      // starts the next paused run. A run counts as tried only once a restart has begun.
      if (state.autoResume && !state.busy) {
        const next = summary.stalled.find(
          (job) => job.state === 'interrupted' && !tried.has(job.id),
        );
        if (next) {
          tried.add(next.id);
          void resume(next, true);
        }
      }
    } catch (error) {
      if (!live) return;
      if (error instanceof ContentError && (error.status === 401 || error.status === 403)) {
        stop();
        hooks.rejected?.(error.status);
        return;
      }
      update({ failure: explain(error) });
    } finally {
      loading = false;
    }
  }

  /** Reads several pages of runs, so folders with older runs still show. */
  async function recentJobs() {
    const jobs: LibraryJob[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < JOB_PAGES; page++) {
      const result = await client.libraryJobs({ limit: JOB_PAGE, ...(cursor ? { cursor } : {}) });
      jobs.push(...result.jobs);
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    return jobs;
  }

  /** Starts a paused job again. */
  async function resume(job: LibraryJob, automatic = false) {
    if (state.busy) return;
    update({ busy: job.id });
    try {
      await client.resumeLibraryJob(job.id);
      update({
        restartFailure: null,
        ...(automatic ? { resumed: [...state.resumed.filter((id) => id !== job.id), job.id] } : {}),
      });
    } catch (error) {
      if (!live) return;
      if (error instanceof ContentError && (error.status === 401 || error.status === 403)) {
        // The session ended: leave the owner view, the same as a status check would.
        stop();
        hooks.rejected?.(error.status);
        return;
      }
      // The run stays in the stopped list for the owner to try again; say why it didn't start.
      update({
        restartFailure: `${automatic ? "A paused run couldn't restart on its own" : "The run couldn't restart"}: ${explain(error)}`,
      });
    } finally {
      update({ busy: null });
    }
    await load();
  }

  function stop() {
    live = false;
    clearInterval(timer);
  }

  return {
    subscribe: store.subscribe,
    start() {
      void load();
      timer = setInterval(() => {
        if (!globalThis.document?.hidden) void load();
      }, POLL_MS);
    },
    refresh: load,
    resume,
    setAutoResume(on: boolean) {
      try {
        storage?.setItem(AUTO_RESUME_KEY, on ? 'on' : 'off');
      } catch {
        // Blocked storage keeps the choice for this visit only.
      }
      update({ autoResume: on });
    },
    dismiss(name: string) {
      update({ lost: state.lost.filter((lost) => lost !== name) });
    },
    stop,
  };
}
export type StatusBarController = ReturnType<typeof createStatusBar>;

/** The browser's storage, or nothing when the browser blocks it. */
function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function readSetting(storage: Pick<Storage, 'getItem'> | undefined) {
  try {
    return storage?.getItem(AUTO_RESUME_KEY) ?? null;
  } catch {
    return null;
  }
}
