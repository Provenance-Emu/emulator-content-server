import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runRetryingWhenBusy } from './retry-when-busy.mjs';

// A stand-in for hdiutil: fails the first `busy` calls the way macOS does, then
// fails with `other` if set, or succeeds.
async function fakeTool(directory, { busy = 0, other = '' }) {
  const tool = join(directory, 'tool');
  const calls = join(directory, 'calls');
  await writeFile(calls, '');
  await writeFile(
    tool,
    `#!/bin/bash
echo call >> ${JSON.stringify(calls)}
count=$(wc -l < ${JSON.stringify(calls)})
if (( count <= ${busy} )); then echo 'hdiutil: create failed - Resource busy' >&2; exit 1; fi
${other ? `echo ${JSON.stringify(other)} >&2; exit 1` : 'exit 0'}
`,
  );
  await chmod(tool, 0o755);
  return { tool, calls };
}

const callCount = async (calls) =>
  (await readFile(calls, 'utf8')).split('\n').filter(Boolean).length;

for (const [description, setup, attempts, outcome, expectedCalls, expectedWaits] of [
  ['a busy disk image is created on a later try', { busy: 2 }, 4, 'ok', 3, 2],
  ['a disk image that stays busy fails after the last try', { busy: 9 }, 3, /Resource busy/, 3, 2],
  [
    'any other failure is not retried',
    { other: 'hdiutil: create failed - No space' },
    4,
    /No space/,
    1,
    0,
  ],
]) {
  test(description, { skip: process.platform === 'win32' }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ecs-retry-busy-test-'));
    try {
      const { tool, calls } = await fakeTool(directory, setup);
      const waits = [];
      const run = runRetryingWhenBusy(tool, ['create'], {
        attempts,
        sleep: async (ms) => waits.push(ms),
        log: () => {},
      });
      if (outcome === 'ok') await run;
      else await assert.rejects(run, outcome);
      assert.equal(await callCount(calls), expectedCalls);
      assert.equal(waits.length, expectedWaits);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
