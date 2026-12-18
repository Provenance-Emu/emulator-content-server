import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuWasOpen } from '../src/lib/action-menu.js';

test('a pointer click on the trigger closes a menu its own press already dismissed', () => {
  // The press light-dismissed the open menu, so it reads closed by click time.
  assert.equal(menuWasOpen(1, true, false), true);
  // A press while the menu was closed opens it.
  assert.equal(menuWasOpen(1, false, false), false);
});

test('a keyboard click goes by the menu as it is now, never by an earlier press', () => {
  // A press that never became a click leaves no trace on the next Enter or Space.
  assert.equal(menuWasOpen(0, true, false), false);
  assert.equal(menuWasOpen(0, false, true), true);
});
