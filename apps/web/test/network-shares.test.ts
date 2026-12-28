import assert from 'node:assert/strict';
import test from 'node:test';
import { shareDraft, shareFormProblem } from '../src/lib/network-shares.js';

test('a share form says what to fix before anything is sent', () => {
  const form = (address: string, username = '', password = '') => ({ address, username, password });
  assert.equal(shareFormProblem(form('smb://nas.local/games')), null);
  assert.equal(shareFormProblem(form('\\\\nas\\games\\nes', 'player', 'secret')), null);
  assert.equal(shareFormProblem(form('//nas/games')), null);
  assert.match(shareFormProblem(form('')) ?? '', /Enter the share address/);
  assert.match(shareFormProblem(form('nas/games')) ?? '', /smb:\/\//);
  assert.match(shareFormProblem(form('smb://nas')) ?? '', /share name/);
  assert.match(shareFormProblem(form('smb://player:secret@nas/games')) ?? '', /out of the address/);
  assert.match(shareFormProblem(form('smb://nas/games', ' ', 'secret')) ?? '', /name that goes/);
});

test('a share request carries a password only with its name', () => {
  assert.deepEqual(
    shareDraft({ address: ' smb://nas/games ', username: '', password: 'x' }, 'lib'),
    {
      address: 'smb://nas/games',
      libraryId: 'lib',
      watch: true,
    },
  );
  assert.deepEqual(
    shareDraft({ address: 'smb://nas/games', username: ' player ', password: 'secret' }, 'lib'),
    {
      address: 'smb://nas/games',
      username: 'player',
      password: 'secret',
      libraryId: 'lib',
      watch: true,
    },
  );
});
