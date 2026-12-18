import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inOrder, settled } from '../src/lib/folder-saves.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a later save for the same folder waits for the earlier one, so the newer setting lands last', async () => {
  const first = deferred();
  const order: string[] = [];
  const older = inOrder('disc:root', async () => {
    order.push('older starts');
    await first.promise;
    order.push('older ends');
  });
  const newer = inOrder('disc:root', async () => {
    order.push('newer starts');
  });
  await tick();
  assert.deepEqual(order, ['older starts']);
  first.resolve();
  await Promise.all([older, newer]);
  assert.deepEqual(order, ['older starts', 'older ends', 'newer starts']);
});

test('a failed save still lets the next one run, and reports its own failure', async () => {
  const failed = inOrder('disc:fail', async () => {
    throw new Error('offline');
  });
  const next = inOrder('disc:fail', async () => 'saved');
  await assert.rejects(failed, /offline/);
  assert.equal(await next, 'saved');
});

test('a newly opened dialog can wait for saves already in flight before it reads', async () => {
  const gate = deferred();
  let done = false;
  void inOrder('watch:root', async () => {
    await gate.promise;
    done = true;
  });
  let ready = false;
  const waiting = settled('watch:root').then(() => {
    ready = true;
  });
  await tick();
  assert.equal(ready, false);
  gate.resolve();
  await waiting;
  assert.equal(done, true);
  await settled('watch:other');
});

test('saves for different folders do not wait on each other', async () => {
  const gate = deferred();
  void inOrder('disc:a', () => gate.promise);
  let ran = false;
  await inOrder('disc:b', async () => {
    ran = true;
  });
  assert.equal(ran, true);
  gate.resolve();
});
