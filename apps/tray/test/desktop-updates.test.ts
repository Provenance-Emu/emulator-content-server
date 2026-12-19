import assert from 'node:assert/strict';
import test from 'node:test';
import { get } from 'svelte/store';
import {
  createDesktopUpdates,
  type DesktopStatus,
  desktopView,
} from '../src/lib/desktop-updates.js';

const release: DesktopStatus = {
  installed: 'v0.1.7-alpha.5',
  channel: 'release',
  phase: 'current',
  checked: 123,
};
test('tagged apps never direct owners to the nightly feed', () => {
  const view = desktopView(release);
  assert.equal(view.build, release.installed);
  assert.ok(view.release.endsWith('/releases'));
  assert.ok(view.canCheck);
  const nightly = desktopView({
    ...release,
    channel: 'nightly',
    installed: 'a'.repeat(40),
    phase: 'installing',
  });
  assert.equal(nightly.build, 'a'.repeat(12));
  assert.ok(nightly.release.endsWith('/tag/nightly'));
  assert.equal(nightly.canCheck, false);
});

test('a manual check uses the native worker and supersedes an older status read', async () => {
  let resolve!: (status: DesktopStatus) => void;
  const pending = new Promise<DesktopStatus>((done) => {
    resolve = done;
  });
  const store = createDesktopUpdates(async (check) =>
    check ? { ...release, phase: 'checking' } : pending,
  );
  const stop = store.start();
  try {
    await store.check();
    resolve(release);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(get(store)?.phase, 'checking');
  } finally {
    stop();
  }
});

test('a failed update identifies the stage and allows an immediate retry', () => {
  const failed = desktopView({ ...release, phase: 'failed', failedAt: 'verifying' });
  assert.match(failed.message, /signature verification/);
  assert.ok(failed.canCheck);
  assert.equal(desktopView({ ...release, phase: 'disabled', channel: 'disabled' }).canCheck, false);
});
