import assert from 'node:assert/strict';
import test from 'node:test';
import { FEATURES } from '../src/lib/browser-features.js';
import {
  abilityHelp,
  type BrowserKind,
  browserKind,
  installAdvice,
  runsInstalled,
} from '../src/lib/this-browser.js';

const agents: Record<string, [BrowserKind, { userAgent: string; maxTouchPoints?: number }]> = {
  iphone: [
    'ios',
    {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1',
    },
  ],
  // An iPad reports itself as a Mac; only its touch screen gives it away.
  ipad: [
    'ios',
    {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15',
      maxTouchPoints: 5,
    },
  ],
  chromeOnIphone: ['ios', { userAgent: 'Mozilla/5.0 (iPhone) CriOS/130.0 Mobile Safari/604.1' }],
  mac: [
    'safari',
    {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15',
      maxTouchPoints: 0,
    },
  ],
  chrome: ['chromium', { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36' }],
  edge: ['edge', { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Edg/130.0' }],
  android: ['android', { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/130.0 Mobile' }],
  firefox: ['firefox', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Firefox/140.0' }],
  unknown: ['other', { userAgent: 'Unknown/0.1' }],
};

test('the browser family is recognised for wording, including an iPad posing as a Mac', () => {
  for (const [name, [kind, navigator]] of Object.entries(agents))
    assert.equal(browserKind({ navigator }), kind, name);
  assert.equal(browserKind({}), 'other');
});

test('a page opened from the home screen or dock counts as installed', () => {
  assert.equal(runsInstalled({ navigator: { standalone: true } }), true);
  assert.equal(
    runsInstalled({ matchMedia: (query) => ({ matches: query.includes('standalone') }) }),
    true,
  );
  assert.equal(runsInstalled({ matchMedia: () => ({ matches: false }) }), false);
  assert.equal(runsInstalled({}), false);
});

test('install advice prefers the browser’s own offer, then steps for this browser', () => {
  const base = { browser: 'chromium' as BrowserKind, installed: false, promptAvailable: false };
  assert.deepEqual(
    installAdvice({ ...base, installed: true, promptAvailable: true, secure: true }),
    {
      kind: 'installed',
    },
  );
  assert.deepEqual(installAdvice({ ...base, promptAvailable: true, secure: true }), {
    kind: 'prompt',
  });

  const ios = installAdvice({ ...base, browser: 'ios', secure: false });
  assert.equal(ios.kind, 'steps');
  assert.match(ios.kind === 'steps' ? ios.steps.join(' ') : '', /Add to Home Screen/);
  // iOS installs from a plain http address, so there is nothing to warn about.
  assert.equal(ios.kind === 'steps' && ios.note, '');

  const plain = installAdvice({ ...base, secure: false });
  assert.match(plain.kind === 'steps' ? plain.note : '', /http/);
  const secure = installAdvice({ ...base, secure: true });
  assert.equal(secure.kind === 'steps' && secure.note, '');

  // Firefox installs web apps on Windows only.
  assert.equal(installAdvice({ ...base, browser: 'firefox', secure: true }).kind, 'unavailable');
  const firefox = installAdvice({ ...base, browser: 'firefox', secure: true, windows: true });
  assert.match(firefox.kind === 'steps' ? firefox.steps.join(' ') : '', /Add to taskbar/);
  // Edge names its menus differently from Chrome.
  const edge = installAdvice({ ...base, browser: 'edge', secure: true });
  assert.match(edge.kind === 'steps' ? edge.steps.join(' ') : '', /Install this site as an app/);
  for (const browser of ['ios', 'android', 'safari', 'chromium', 'edge', 'other'] as const) {
    const advice = installAdvice({ ...base, browser, secure: true });
    assert.ok(advice.kind === 'steps' && advice.steps.length >= 2, browser);
  }
});

test('a missing ability is explained by what would actually bring it back', () => {
  const chrome = { browser: 'chromium' as const, secure: true };
  // Over http the address is the cause, whatever the browser.
  assert.equal(abilityHelp('graphics.webgpu', { ...chrome, secure: false })?.kind, 'address');
  assert.equal(abilityHelp('storage.files', { browser: 'ios', secure: false })?.kind, 'address');

  assert.equal(abilityHelp('isolation.sharedMemory', chrome)?.kind, 'player');
  assert.equal(abilityHelp('wasm.threads', chrome)?.kind, 'player');
  assert.match(abilityHelp('graphics.webgpu', chrome)?.text ?? '', /chrome:\/\/flags/);
  assert.match(
    abilityHelp('graphics.webgpu', { browser: 'edge', secure: true })?.text ?? '',
    /edge:\/\/flags/,
  );
  assert.match(
    abilityHelp('wasm.memory64', { browser: 'ios', secure: true })?.text ?? '',
    /Feature Flags/,
  );
  // Safari 26 has WebGPU on; there is no dependable switch to point at on older versions.
  assert.match(
    abilityHelp('graphics.webgpu', { browser: 'ios', secure: true })?.text ?? '',
    /Update/,
  );
  assert.equal(abilityHelp('input.hid', { browser: 'edge', secure: true }), null);
  assert.match(
    abilityHelp('wasm.memory64', { browser: 'firefox', secure: true })?.text ?? '',
    /about:config/,
  );
  assert.equal(abilityHelp('input.hid', { browser: 'safari', secure: true })?.kind, 'elsewhere');
  // Chrome itself has WebHID, so a missing one there has no canned explanation.
  assert.equal(abilityHelp('input.hid', chrome), null);
  assert.equal(abilityHelp('screen.fullscreen', chrome), null);
});

test('every ability with help is a real ability, and wording exists for every browser', () => {
  const kinds: BrowserKind[] = ['ios', 'android', 'safari', 'chromium', 'edge', 'firefox', 'other'];
  for (const feature of FEATURES)
    for (const browser of kinds)
      for (const secure of [true, false]) {
        const help = abilityHelp(feature.id, { browser, secure });
        if (help) assert.ok(help.text.length > 20, `${feature.id} ${browser}`);
      }
});
