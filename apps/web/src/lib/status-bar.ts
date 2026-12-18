import type { ContentClient, ContentRootSummary, LibraryJob } from '@ecs/client';
import { ContentError } from '@ecs/client';
import { writable } from 'svelte/store';
import { explain } from './problems.js';

/**
 * The status bar: what the server is doing, what is stuck, what waits for a decision and which
 * drives are connected, read every few seconds while the page is open.
 */

/** A running job that has not moved for this long is shown as stuck. */
export const STALL_MS = 10 * 60_000;
const POLL_MS = 15_000;
const AUTO_RESUME_KEY = 'ecs.status.autoResume';

export interface Volume {
  /** The drive's name, or "This computer" for folders on the system drive. */
  name: string;
  folders: ContentRootSummary[];
  online: boolean;
}

export interface StatusSummary {
  running: LibraryJob[];
  stalled: LibraryJob[];
  /** Games waiting for a decision across the latest look-up for each folder or library. */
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

/** The drive a server folder lives on, from its path. */
export function volumeName(path: string): string {
  const mac = /^\/Volumes\/([^/]+)/.exec(path);
  if (mac?.[1]) return mac[1];
  const linux =
    /^\/(?:media|run\/media)\/[^/]+\/([^/]+)/.exec(path) ?? /^\/mnt\/([^/]+)/.exec(path);
  if (linux?.[1]) return linux[1];
  const windows = /^([A-Za-z]):[\\/]/.exec(path);
  if (windows?.[1] && windows[1].toUpperCase() !== 'C') return `${windows[1].toUpperCase()}:`;
  const share = /^\\\\([^\\]+)\\([^\\]+)/.exec(path);
  if (share?.[2]) return share[2];
  return 'This computer';
}

export function summarize(
  jobs: LibraryJob[],
  roots: ContentRootSummary[],
  now = Date.now(),
): StatusSummary {
  // Only the newest run for each kind and scope counts; an older run was superseded.
  const latest = new Map<string, LibraryJob>();
  for (const job of jobs) {
    const key = scopeKey(job);
    const seen = latest.get(key);
    if (!seen || time(job.createdAt) > time(seen.createdAt)) latest.set(key, job);
  }
  const current = [...latest.values()].sort((a, b) => time(b.createdAt) - time(a.createdAt));
  const stuck = (job: LibraryJob) =>
    job.state === 'interrupted' ||
    (job.state === 'running' && now - time(job.updatedAt) > STALL_MS);
  const running = current.filter(
    (job) => (job.state === 'running' || job.state === 'queued') && !stuck(job),
  );
  const stalled = current.filter(stuck);
  let review = 0;
  let reviewJob: LibraryJob | null = null;
  for (const job of current) {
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
  const byName = new Map<string, Volume>();
  for (const root of roots) {
    const name = volumeName(root.root.path);
    const volume = byName.get(name) ?? { name, folders: [], online: true };
    volume.folders.push(root);
    // A drive is offline when every folder on it is; unknown counts as online.
    volume.online = volume.folders.some((folder) => folder.online !== false);
    byName.set(name, volume);
  }
  const volumes = [...byName.values()].sort(
    (a, b) => Number(a.online) - Number(b.online) || a.name.localeCompare(b.name),
  );
  return { running, stalled, review, reviewJobId: reviewJob?.id ?? null, volumes };
}

/** Asks the scans page to open quick review for this run. */
export const reviewRequest = writable<string | null>(null);

type Client = Pick<
  ContentClient,
  'libraryJobs' | 'rootSummaries' | 'resumeLibraryJob' | 'cancelLibraryJob'
>;

export interface StatusBarState {
  summary: StatusSummary | null;
  /** Drives that went offline while this page was open; cleared when they come back. */
  lost: string[];
  autoResume: boolean;
  resumed: string[];
  busy: string | null;
  failure: string | null;
}

export function createStatusBar(
  client: Client,
  hooks: {
    rejected?: (status: 401 | 403) => void;
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
  } = {},
) {
  const storage = hooks.storage ?? globalThis.localStorage;
  let state: StatusBarState = {
    summary: null,
    lost: [],
    autoResume: storage?.getItem(AUTO_RESUME_KEY) !== 'off',
    resumed: [],
    busy: null,
    failure: null,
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
      const [jobs, roots] = await Promise.all([
        client.libraryJobs({ limit: 30 }),
        client.rootSummaries(),
      ]);
      if (!live) return;
      const summary = summarize(jobs.jobs, roots.items);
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

  /** Starts a stopped or stuck job again. A stuck running job is cancelled first. */
  async function resume(job: LibraryJob, automatic = false) {
    if (state.busy) return;
    update({ busy: job.id, failure: null });
    try {
      if (job.state === 'running') await client.cancelLibraryJob(job.id);
      await client.resumeLibraryJob(job.id);
      if (automatic) update({ resumed: [...state.resumed.filter((id) => id !== job.id), job.id] });
    } catch (error) {
      // An automatic restart that fails stays in the stuck list for the owner to try.
      if (!automatic) update({ failure: explain(error) });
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
      storage?.setItem(AUTO_RESUME_KEY, on ? 'on' : 'off');
      update({ autoResume: on });
    },
    dismiss(name: string) {
      update({ lost: state.lost.filter((lost) => lost !== name) });
    },
    stop,
  };
}
export type StatusBarController = ReturnType<typeof createStatusBar>;
