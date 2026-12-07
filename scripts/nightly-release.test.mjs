import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const library = fileURLToPath(new URL('./nightly-release.sh', import.meta.url));
const commit = 'a2c8998c8d072e6c95f9afa554455572f52e7f79';
const repo = 'Provenance-Emu/emulator-content-server';
const skip = process.platform === 'win32';

function run(script, { input = '', env = {} } = {}) {
  const result = spawnSync('bash', ['-euo', 'pipefail', '-c', `source "$0"\n${script}`, library], {
    input,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { status: result.status, output: result.stdout };
}

test('nightly titles carry the build date and commit', { skip }, () => {
  assert.equal(
    run(`nightly_release_title ${commit} 2026-12-07`).output,
    'Emulation Server nightly (latest) — 2026-12-07 · a2c8998\n',
  );
  assert.equal(
    run(`nightly_release_title ${commit} 2026-12-07 "$(nightly_snapshot_tag 2026-12-07)"`).output,
    'Emulation Server nightly — 2026-12-07 · a2c8998\n',
  );
  assert.equal(run('nightly_snapshot_tag 2026-12-07').output, 'nightly-2026.12.07\n');
});

test('only dated snapshots beyond the newest are pruned', { skip }, () => {
  const tags = [
    'nightly',
    'nightly-2026.12.05',
    '0.1.8',
    'nightly-2026.12.07',
    'v0.1.6-alpha.1',
    'nightly-2026.11.30',
    'nightly-2026.12.06',
    'nightly-extra',
  ].join('\n');
  assert.equal(
    run('nightly_snapshots_to_prune 2', { input: tags }).output,
    'nightly-2026.12.05\nnightly-2026.11.30\n',
  );
  const none = run('nightly_snapshots_to_prune 10', { input: 'nightly\n0.1.8\n' });
  assert.deepEqual(none, { status: 0, output: '' });
});

test('notes link the downloads of the release they describe', { skip }, () => {
  const rolling = run(`write_nightly_notes ${repo} ${commit} 42 fresh`, {
    env: { NIGHTLY_DATE: '2026-12-07' },
  }).output;
  assert.match(rolling, /built on \*\*2026-12-07\*\*/);
  assert.match(rolling, /releases\/download\/nightly\/Emulation-Server-nightly-windows-x64\.msi/);
  assert.match(rolling, /Swift client SDK/);

  const snapshot = run(`write_nightly_notes ${repo} ${commit} 42 fresh`, {
    env: { NIGHTLY_DATE: '2026-12-07', NIGHTLY_TAG: 'nightly-2026.12.07' },
  }).output;
  assert.match(snapshot, /releases\/download\/nightly-2026\.12\.07\/Emulation-Server-nightly-/);
  assert.doesNotMatch(snapshot, /releases\/download\/nightly\//);
  assert.match(snapshot, /releases\/tag\/nightly\)/);
});

test('the issue status block is replaced in place and nothing else changes', { skip }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ecs-nightly-status-'));
  try {
    const block = join(directory, 'status.md');
    await writeFile(block, run(`nightly_status_block ${repo} ${commit} 42 2026-12-07`).output);
    const body = [
      'Intro',
      '<!-- nightly-status:start -->',
      'The November 6 nightly is stale.',
      '<!-- nightly-status:end -->',
      'What to test',
      '',
    ].join('\n');
    const replaced = run(`nightly_replace_status "${block}"`, { input: body });
    assert.equal(replaced.status, 0);
    assert.match(replaced.output, /^Intro\n<!-- nightly-status:start -->\nThe current nightly/);
    assert.match(replaced.output, /\*\*2026-12-07\*\* from \[`a2c8998`\]/);
    assert.match(replaced.output, /<!-- nightly-status:end -->\nWhat to test\n$/);
    assert.doesNotMatch(replaced.output, /November 6/);
    // Running it again must not stack a second block.
    const again = run(`nightly_replace_status "${block}"`, { input: replaced.output });
    assert.equal(again.output, replaced.output);

    assert.notEqual(run(`nightly_replace_status "${block}"`, { input: 'No markers\n' }).status, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const sdk = fileURLToPath(new URL('./sdk-release-notes.sh', import.meta.url));

test('SDK release notes say what the release is, once', { skip }, () => {
  const notes = (input) =>
    spawnSync(
      'bash',
      ['-euo', 'pipefail', '-c', `source "$0"\nsdk_release_notes ${repo} 0.1.8`, sdk],
      { input, encoding: 'utf8' },
    ).stdout;
  const first = notes("## What's Changed\n* A change\n");
  assert.match(first, /^<!-- sdk-release-header -->\n\*\*For app developers\.\*\*/);
  assert.match(first, /releases\/tag\/nightly/);
  assert.match(first, /with version `0\.1\.8`/);
  assert.match(first, /\n## What's Changed\n\* A change\n$/);
  assert.equal(notes(first), first);
});
