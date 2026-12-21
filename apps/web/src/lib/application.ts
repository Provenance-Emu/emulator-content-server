import { type Capabilities, type ContentClient, ContentError, type Library } from '@ecs/client';
import { type Readable, writable } from 'svelte/store';
import {
  type ChangeWatch,
  createChangeWatch,
  defaultPollScheduler,
  type PollScheduler,
} from './change-watch.js';
import { explain, isForbidden, isUnauthorized } from './problems.js';
import type { SessionStore, StoredSession } from './session.js';
import { clearCredentialUploads } from './upload-journal.js';

export type { SessionStore } from './session.js';

export interface ServerContext {
  key: string;
  origin: string;
  label: string;
  client: ContentClient;
  sessions: SessionStore;
  openPlayer(relativeHref: string): void;
  openDocumentation?(href: string): void;
}

export interface ApplicationState {
  contextKey: string;
  /** Capture when rendering Login; adoption rejects callbacks from an older authentication lifetime. */
  authEpoch: number;
  capabilities: Capabilities | null;
  reachable: boolean | null;
  settled: boolean;
  signedIn: boolean;
  hasSession: boolean;
  owner: boolean;
  libraries: Library[];
  failure: string | null;
  localWarning?: string | null;
  /** Refresh the visible bounded page; clear it first if its scope is no longer accessible. */
  invalidation: number;
  liveNotice?: string;
  liveScope?: { revision: number; libraries: (string | null)[] };
}

export interface ApplicationController extends Readable<ApplicationState> {
  start(): Promise<void>;
  /** Coalesce a fresh connection/discovery cycle after any current cycle. Signed-out users only refresh public status. */
  revalidate(): Promise<void>;
  signOut(): Promise<void>;
  dispose(): void;
  adoptSession(session: StoredSession, expectedEpoch: number): Promise<boolean>;
}

/** A context/client is owned by one controller. Dispose it before replacing the context epoch. */
export function createApplication(
  context: ServerContext,
  scheduler: PollScheduler = defaultPollScheduler,
): ApplicationController {
  const contextKey = context.key;
  let current: ApplicationState = {
    contextKey,
    authEpoch: 0,
    capabilities: null,
    reachable: null,
    settled: false,
    signedIn: false,
    hasSession: false,
    owner: false,
    libraries: [],
    failure: null,
    localWarning: null,
    invalidation: 0,
  };
  const store = writable(current);
  let epoch = 0;
  let disposed = false;
  let started: Promise<void> | null = null;
  let timer: { handle: unknown } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let watcher: ChangeWatch | null = null;
  let acceptedToken: string | undefined;
  let unsubscribeSession: (() => void) | undefined;
  let feedChanged = false;
  let rootsSignature = '';
  let idleCycles = 0;
  let retryAt = 0;
  let needsAuthentication = true;
  let activeCycle: { run: number; promise: Promise<void> } | null = null;
  let revalidation: { run: number; promise: Promise<void> } | null = null;

  const live = (run: number) => !disposed && context.key === contextKey && run === epoch;
  function update(patch: Partial<ApplicationState>) {
    current = { ...current, ...patch };
    store.set(current);
  }
  function clearTimer() {
    if (timer) scheduler.clearTimeout(timer.handle);
    timer = null;
  }
  function stopWatch() {
    clearTimeout(noticeTimer);
    if (current.liveNotice) update({ liveNotice: undefined });
    watcher?.dispose();
    watcher = null;
    feedChanged = false;
    rootsSignature = '';
    idleCycles = 0;
  }
  function forget() {
    void clearCredentialUploads(context.origin, acceptedToken).catch(() => {
      if (!disposed && context.key === contextKey)
        update({
          localWarning:
            'Saved upload progress could not be checked or cleared on this device. Clear this site’s stored data to remove it.',
        });
    });
    epoch++;
    needsAuthentication = false;
    stopWatch();
    acceptedToken = undefined;
    context.sessions.clear();
    context.client.setToken(undefined);
    update({
      authEpoch: epoch,
      signedIn: false,
      hasSession: false,
      owner: false,
      libraries: [],
      settled: true,
      failure: null,
      invalidation: current.invalidation + 1,
    });
  }
  function schedule(run: number) {
    // Queued/manual revalidation owns the next cycle, including its final timeout.
    if (!live(run) || timer || revalidation?.run === run) return;
    timer = {
      handle: scheduler.setTimeout(
        async () => {
          timer = null;
          if (typeof document !== 'undefined' && document.hidden) schedule(run);
          else await cycle(run);
        },
        Math.max(15_000, retryAt - Date.now()),
      ),
    };
  }
  async function publicStatus(run: number) {
    try {
      const capabilities = await context.client.capabilities();
      if (live(run)) update({ capabilities, reachable: true, failure: null });
    } catch (error) {
      if (live(run)) {
        if (error instanceof ContentError && error.status === 429)
          retryAt = Date.now() + (error.retryAfterMs ?? 60_000);
        update({ reachable: false, failure: explain(error) });
      }
    }
  }
  async function discover(run: number): Promise<'ok' | 'error' | 'unauthorized' | 'stale'> {
    // Auth changes clear current.owner; only this epoch's confirmed authority survives a transient check.
    let owner = current.owner;
    let failure: string | null = null;
    try {
      const roots = await context.client.roots();
      if (!live(run)) return 'stale';
      const signature = JSON.stringify(roots.items);
      if (signature !== rootsSignature) feedChanged = true;
      rootsSignature = signature;
      owner = true;
    } catch (error) {
      if (!live(run)) return 'stale';
      if (isUnauthorized(error)) return 'unauthorized';
      if (isForbidden(error)) owner = false;
      else if (error instanceof ContentError && error.status === 429) {
        retryAt = Date.now() + (error.retryAfterMs ?? 60_000);
        update({ failure: explain(error) });
        return 'error';
      } else failure = explain(error);
    }
    try {
      const listing = await context.client.browseLibraries();
      if (!live(run)) return 'stale';
      if (
        !current.signedIn ||
        owner !== current.owner ||
        JSON.stringify(listing.items) !== JSON.stringify(current.libraries)
      )
        feedChanged = true;
      update({ signedIn: true, owner, libraries: listing.items, failure });
      return 'ok';
    } catch (error) {
      if (!live(run)) return 'stale';
      if (isUnauthorized(error)) return 'unauthorized';
      if (isForbidden(error)) {
        update({ signedIn: true, owner, libraries: [], failure: null });
        return 'ok';
      }
      if (error instanceof ContentError && error.status === 429)
        retryAt = Date.now() + (error.retryAfterMs ?? 60_000);
      update({ owner, failure: explain(error) });
      return 'error';
    }
  }
  async function watch(run: number) {
    if (!live(run) || !current.signedIn) return;
    if (watcher) {
      await watcher.poll();
    } else {
      watcher = createChangeWatch(context.client, {
        scheduler: null,
        snapshot: true,
        ...(current.capabilities?.features?.changeStream
          ? {
              live(count: number, libraries: (string | null)[]) {
                if (!live(run)) return;
                clearTimeout(noticeTimer);
                update({
                  invalidation: current.invalidation + 1,
                  liveScope: { revision: current.invalidation + 1, libraries },
                  liveNotice:
                    count === 1 ? 'Library change received.' : `${count} library changes received.`,
                });
                noticeTimer = setTimeout(() => {
                  if (live(run)) update({ liveNotice: undefined });
                }, 3000);
              },
            }
          : {}),
        invalidate() {
          if (live(run)) feedChanged = true;
        },
        unauthorized() {
          if (live(run)) {
            forget();
            schedule(epoch);
          }
        },
      });
      await watcher.start();
    }
  }
  async function performCycle(task: { run: number; promise: Promise<void> }) {
    let run = task.run;
    try {
      if (Date.now() < retryAt) return;
      await publicStatus(run);
      if (!live(run) || Date.now() < retryAt) return;
      if (needsAuthentication || current.signedIn) {
        let result = await discover(run);
        if (!live(run)) return;
        if (result === 'unauthorized') {
          const retryWithoutToken = needsAuthentication && acceptedToken !== undefined;
          forget();
          run = epoch;
          // The anonymous retry continues this same cycle under the new auth epoch.
          task.run = run;
          if (retryWithoutToken) {
            needsAuthentication = true;
            result = await discover(run);
          } else result = 'unauthorized';
          if (!live(run)) return;
        }
        if (result === 'ok') needsAuthentication = false;
        // Sign-in can render once discovery finishes, while the change feed catches up.
        if (!current.settled) update({ settled: true });
        if (Date.now() >= retryAt) await watch(run);
        if (!live(run)) return;
        // Reconcile item-level access and unassigned inventory that have no feed events.
        if (result === 'ok') idleCycles++;
        if (feedChanged || (result === 'ok' && (idleCycles >= 4 || revalidation?.run === run))) {
          idleCycles = 0;
          feedChanged = false;
          update({ invalidation: current.invalidation + 1 });
        }
      }
      if (live(run) && !current.settled) update({ settled: true });
    } finally {
      schedule(run);
    }
  }
  function cycle(run: number): Promise<void> {
    const task = { run, promise: Promise.resolve() };
    activeCycle = task;
    task.promise = performCycle(task);
    const finished = () => {
      if (activeCycle === task) activeCycle = null;
    };
    void task.promise.then(finished, finished);
    return task.promise;
  }
  return {
    subscribe: store.subscribe,
    start() {
      if (disposed || context.key !== contextKey) return Promise.resolve();
      if (!started) {
        const stored = context.sessions.load();
        acceptedToken = stored?.token;
        context.client.setToken(acceptedToken);
        update({ hasSession: !!stored });
        unsubscribeSession = context.sessions.subscribe?.(() => {
          if (disposed || context.key !== contextKey) return;
          const next = context.sessions.load();
          if (next?.token === acceptedToken) return;
          // Retire the previous authentication lifetime before making any new request.
          clearTimer();
          stopWatch();
          epoch++;
          context.client.setToken(undefined);
          acceptedToken = next?.token;
          context.client.setToken(acceptedToken);
          needsAuthentication = !!next;
          update({
            authEpoch: epoch,
            signedIn: false,
            hasSession: !!next,
            owner: false,
            libraries: [],
            settled: true,
            failure: null,
            invalidation: current.invalidation + 1,
          });
          if (next) void cycle(epoch);
          else schedule(epoch);
        });
        started = cycle(epoch);
      }
      return started;
    },
    revalidate() {
      const run = epoch;
      if (!live(run)) return Promise.resolve();
      if (revalidation?.run === run) return revalidation.promise;
      clearTimer();
      const previous = activeCycle?.run === run ? activeCycle.promise : Promise.resolve();
      const promise = previous.then(() => {
        if (!live(run)) return;
        // The preceding cycle may have scheduled its next timeout while we waited.
        clearTimer();
        return cycle(run);
      });
      const task = { run, promise };
      revalidation = task;
      const finished = () => {
        if (revalidation === task) {
          revalidation = null;
          schedule(run);
        }
      };
      void promise.then(finished, finished);
      return promise;
    },
    async signOut() {
      if (disposed || context.key !== contextKey) return;
      // Start revocation while the old token is still installed, then clear locally immediately.
      const revocation = context.client.logout().catch(() => undefined);
      clearTimer();
      forget();
      schedule(epoch);
      await revocation;
      // ContentClient.logout clears its token on success, possibly after a new login completed.
      if (!disposed && context.key === contextKey) context.client.setToken(acceptedToken);
    },
    async adoptSession(session, expectedEpoch) {
      if (!live(expectedEpoch)) {
        // A disposed context is inert. While live, undo Login's pre-callback token mutation.
        if (!disposed && context.key === contextKey) context.client.setToken(acceptedToken);
        return false;
      }
      clearTimer();
      stopWatch();
      epoch++;
      const run = epoch;
      needsAuthentication = true;
      acceptedToken = session.token;
      context.sessions.save({ token: session.token, expiresAt: session.expiresAt });
      context.client.setToken(acceptedToken);
      update({
        authEpoch: run,
        hasSession: true,
        signedIn: false,
        owner: false,
        libraries: [],
        failure: null,
        invalidation: current.invalidation + 1,
      });
      await cycle(run);
      return live(run) && current.signedIn;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeSession?.();
      context.client.setToken(undefined);
      epoch++;
      clearTimer();
      stopWatch();
      acceptedToken = undefined;
      update({
        authEpoch: epoch,
        signedIn: false,
        owner: false,
        libraries: [],
        hasSession: false,
        invalidation: current.invalidation + 1,
      });
    },
  };
}
