import assert from 'node:assert/strict';
import test from 'node:test';
import { licenceGroup, needsGplv2Review } from './mirror-policy.mjs';
import { embeddedRevisions, mirrorDecision } from './mirror-upstream-pins.mjs';

const program = (...texts) =>
  Buffer.concat([
    Buffer.from([0, 97, 115, 109]),
    ...texts.map((text) => Buffer.from(`\0${text}\0`)),
  ]);

test('reads the frontend and core revisions a program reports about itself', () => {
  const found = embeddedRevisions(
    program('46321d6', 'v0.5.0 b14881d', 'eeeeeee', '0123456789abcdef', 'Replay 1800000'),
  );
  assert.deepEqual(found.bare, ['46321d6']);
  assert.deepEqual(found.versioned, ['b14881d', '1800000']);
  assert.deepEqual(embeddedRevisions(program('r26 7392607')).versioned, ['7392607']);
  for (const version of ['3.8.23-14-gb3636f3', '1.2.50-dev (ae1195a)', '20+6ae5bf9', 'git c6fc08d'])
    assert.equal(embeddedRevisions(program(version)).versioned.length, 1, version);
});

test('groups the licence strings the pins record', () => {
  for (const licence of [
    'Non-commercial',
    'MAME',
    'MAME Noncommercial',
    'LGPL/Non-commercial',
    'CC BY-NC 3.0 US (Non-commercial)',
    'BSD 3-Clause and MAME non-commercial',
  ])
    assert.equal(licenceGroup(licence), 'non-commercial', licence);
  for (const licence of ['GPLv2', 'LGPLv3', 'AGPLv3', 'MPLv2.0', 'Zlib|GPLv2'])
    assert.equal(licenceGroup(licence), 'copyleft', licence);
  for (const licence of ['MIT', 'Zlib', 'Public Domain', 'HPND', 'Artistic License'])
    assert.equal(licenceGroup(licence), 'permissive', licence);
  assert.ok(needsGplv2Review('GPLv2') && needsGplv2Review('GPL-2.0'));
  assert.ok(needsGplv2Review('Zlib|GPLv2'));
  assert.ok(!needsGplv2Review('GPLv2+') && !needsGplv2Review('GPLv3'));
  assert.ok(!needsGplv2Review('LGPLv2.1+'));
});

test('a pair is republished only with an allowed licence and both revisions', () => {
  const resolved = { frontend: 'a'.repeat(40), core: 'b'.repeat(40) };
  assert.equal(mirrorDecision({ core: 'x', licence: 'MIT', resolved }).mirror, true);
  assert.equal(mirrorDecision({ core: 'x', licence: 'GPLv3', resolved }).mirror, true);
  assert.match(mirrorDecision({ core: 'x', licence: 'MAME', resolved }).reason, /Non-commercial/);
  assert.match(
    mirrorDecision({ core: 'x', licence: 'MIT', resolved: { ...resolved, core: null } }).reason,
    /Core revision/,
  );
  assert.match(
    mirrorDecision({ core: 'x', licence: 'GPLv2', resolved, review: {} }).reason,
    /not yet/,
  );
  assert.match(
    mirrorDecision({ core: 'x', licence: 'GPLv2', resolved, review: { x: { terms: 'only' } } })
      .reason,
    /version 2 only/,
  );
  assert.equal(
    mirrorDecision({ core: 'x', licence: 'GPLv2', resolved, review: { x: { terms: 'or-later' } } })
      .mirror,
    true,
  );
});
