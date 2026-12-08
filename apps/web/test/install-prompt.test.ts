import assert from 'node:assert/strict';
import test from 'node:test';
import { get } from 'svelte/store';
import { watchInstallPrompt } from '../src/lib/install-prompt.js';

test('an install offer is held until asked for and can be used once', async () => {
  const target = new EventTarget();
  const prompt = watchInstallPrompt(target as unknown as Window);
  assert.equal(get(prompt.available), false);
  assert.equal(await prompt.accept(), false);

  let shown = 0;
  const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: async () => {
      shown++;
    },
    userChoice: Promise.resolve({ outcome: 'accepted' as const }),
  });
  target.dispatchEvent(offer);
  // The browser's own banner is suppressed; the page decides when to show the dialog.
  assert.equal(offer.defaultPrevented, true);
  assert.equal(get(prompt.available), true);

  assert.equal(await prompt.accept(), true);
  assert.equal(shown, 1);
  assert.equal(get(prompt.available), false);
  assert.equal(await prompt.accept(), false);
  assert.equal(shown, 1);
});

test('a dismissed dialog is not reported as installed, and installing clears the offer', async () => {
  const target = new EventTarget();
  const prompt = watchInstallPrompt(target as unknown as Window);
  const offer = () =>
    Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
    });
  target.dispatchEvent(offer());
  assert.equal(await prompt.accept(), false);

  target.dispatchEvent(offer());
  assert.equal(get(prompt.available), true);
  target.dispatchEvent(new Event('appinstalled'));
  assert.equal(get(prompt.available), false);
});
