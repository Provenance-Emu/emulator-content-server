import { type ContentClient, ContentError } from '@ecs/client';
import { isUnauthorized } from './problems.js';

export interface PollScheduler {
  setTimeout(task: () => void | Promise<void>, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultPollScheduler: PollScheduler = {
  setTimeout: (task, milliseconds) =>
    globalThis.setTimeout(() => {
      void task();
    }, milliseconds),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ChangeWatchOptions {
  invalidate(): void;
  snapshot?: boolean;
  live?(count: number, libraries: (string | null)[]): void;
  unauthorized(): void;
  /** null means the application drives poll() on its single shared cadence. */
  scheduler?: PollScheduler | null;
}

export interface ChangeWatch {
  start(): Promise<void>;
  poll(): Promise<void>;
  dispose(): void;
}

/** One cursor per authentication lifetime. No discovery, scans, or content reads. */
export function createChangeWatch(client: ContentClient, options: ChangeWatchOptions): ChangeWatch {
  const scheduler = options.scheduler === undefined ? defaultPollScheduler : options.scheduler;
  let cursor = options.snapshot ? 'now' : '0';
  let legacy = false;
  let stream: AbortController | undefined;
  let retryAt = 0;
  let streamRetryAt = 0;
  let started = false;
  let disposed = false;
  let pending: Promise<void> | null = null;
  let timer: { handle: unknown } | null = null;

  function clearTimer() {
    if (timer) scheduler?.clearTimeout(timer.handle);
    timer = null;
  }
  let flush: ReturnType<typeof setTimeout> | undefined;
  let received = 0;
  const libraries = new Set<string | null>();
  function dispose() {
    clearTimeout(flush);
    disposed = true;
    stream?.abort();
    clearTimer();
  }
  // Only one owner advances the cursor. After EOF the regular cadence repairs any gap
  // before reconnecting. Cancelling an auth lifetime closes its socket immediately.
  async function listen(controller: AbortController) {
    // A buffering proxy or suspended socket may never deliver EOF. After two
    // missed heartbeats, give ordinary cursor polling a minute to take over.
    const stalled = () => {
      streamRetryAt = Date.now() + 60_000;
      controller.abort();
    };
    let deadline = setTimeout(stalled, 35_000);
    try {
      for await (const page of client.streamChanges({ cursor }, controller.signal)) {
        if (disposed) return;
        clearTimeout(deadline);
        deadline = setTimeout(stalled, 35_000);
        cursor = page.nextCursor;
        if (!page.changes.length) continue;
        received += page.changes.length;
        for (const change of page.changes) libraries.add(change.libraryId);
        flush ??= setTimeout(() => {
          flush = undefined;
          if (!disposed) options.live?.(received, [...libraries]);
          received = 0;
          libraries.clear();
        }, 500);
      }
    } catch (error) {
      if (!disposed && isUnauthorized(error)) {
        dispose();
        options.unauthorized();
      }
      if (error instanceof ContentError && error.status === 429)
        retryAt = Date.now() + (error.retryAfterMs ?? 60000);
    } finally {
      clearTimeout(deadline);
      stream = undefined;
    }
  }
  async function catchUp() {
    let changed = false;
    try {
      if (stream || legacy || Date.now() < retryAt) return;
      for (let batch = 0; batch < 4; batch++) {
        const page = await client.changes({ cursor, limit: 100 });
        if (disposed) return;
        const initializing = cursor === 'now';
        changed ||= initializing || page.changes.length > 0;
        if (page.nextCursor === cursor) break;
        cursor = page.nextCursor;
        if (initializing || page.changes.length === 0) break;
      }
      if (options.live && Date.now() >= streamRetryAt && !disposed && !stream && cursor !== 'now') {
        stream = new AbortController();
        void listen(stream);
      }
    } catch (error) {
      if (disposed) return;
      if (isUnauthorized(error)) {
        dispose();
        options.unauthorized();
        return;
      }
      if (error instanceof ContentError) {
        if (cursor === 'now' && error.status === 400) legacy = true;
        if (error.status === 429) retryAt = Date.now() + (error.retryAfterMs ?? 60_000);
      }
      // Keep the last applied cursor. The next cadence retries transient errors.
    } finally {
      if (!disposed && changed) options.invalidate();
    }
  }
  function poll(): Promise<void> {
    if (disposed || !started) return Promise.resolve();
    if (pending) return pending;
    clearTimer();
    pending = catchUp().finally(() => {
      pending = null;
      if (!disposed && scheduler) {
        timer = { handle: scheduler.setTimeout(poll, 15_000) };
      }
    });
    return pending;
  }
  return {
    start() {
      if (disposed) return Promise.resolve();
      if (started) return pending ?? Promise.resolve();
      started = true;
      return poll();
    },
    poll,
    dispose,
  };
}
