/**
 * Words for the "This browser" settings page: how to install the interface as an app here,
 * and what to do about an ability `browser-features.ts` reports as missing.
 *
 * Detection stays in `browser-features.ts` and never reads the browser's name. This file
 * does read it, for one purpose only: the steps differ between browsers, and a page cannot
 * flip a browser's own switches, so the best it can do is say where they are.
 */
import type { FeatureId } from './browser-features.js';

export type BrowserKind = 'ios' | 'android' | 'safari' | 'chromium' | 'edge' | 'firefox' | 'other';

export interface BrowserScope {
  navigator?: { userAgent?: string; maxTouchPoints?: number; standalone?: boolean };
  isSecureContext?: boolean;
  matchMedia?: (query: string) => { matches: boolean };
  location?: {
    protocol: string;
    hostname: string;
    pathname: string;
    search?: string;
    hash?: string;
  };
}

export function browserKind(scope: BrowserScope): BrowserKind {
  const agent = scope.navigator?.userAgent ?? '';
  // An iPad asks for desktop pages by calling itself a Mac; a Mac has no touch screen.
  const touchMac = /Macintosh/.test(agent) && (scope.navigator?.maxTouchPoints ?? 0) > 1;
  if (/iPhone|iPad|iPod/.test(agent) || touchMac) return 'ios';
  if (/Android/.test(agent)) return 'android';
  if (/Firefox\//.test(agent)) return 'firefox';
  // Edge is Chromium with its own menus and its own flags page.
  if (/Edg\//.test(agent)) return 'edge';
  if (/Chrome\/|Chromium\//.test(agent)) return 'chromium';
  if (/Safari\//.test(agent) && /Macintosh/.test(agent)) return 'safari';
  return 'other';
}

/** Opened from a home screen, dock, or app list rather than a browser tab. */
export function runsInstalled(scope: BrowserScope): boolean {
  if (scope.navigator?.standalone === true) return true;
  try {
    return (
      scope.matchMedia?.('(display-mode: standalone)').matches === true ||
      scope.matchMedia?.('(display-mode: window-controls-overlay)').matches === true
    );
  } catch {
    return false;
  }
}

export type InstallAdvice =
  | { kind: 'installed' }
  /** The browser has offered to install; a button here can accept. */
  | { kind: 'prompt' }
  | { kind: 'steps'; steps: string[]; note: string }
  | { kind: 'unavailable'; reason: string };

const insecureNote =
  'This address starts with http, so the browser does not show its own install button. The steps above still work.';

export function installAdvice(input: {
  browser: BrowserKind;
  installed: boolean;
  promptAvailable: boolean;
  secure: boolean;
  /** Firefox installs web apps on Windows only. */
  windows?: boolean;
}): InstallAdvice {
  if (input.installed) return { kind: 'installed' };
  if (input.promptAvailable) return { kind: 'prompt' };
  switch (input.browser) {
    case 'ios':
      return {
        kind: 'steps',
        steps: ['Tap the Share button.', 'Choose Add to Home Screen.', 'Tap Add.'],
        note: '',
      };
    case 'safari':
      return {
        kind: 'steps',
        steps: ['In the menu bar choose File, then Add to Dock.', 'Choose Add.'],
        note: '',
      };
    case 'android':
      return {
        kind: 'steps',
        steps: [
          'Open the browser menu.',
          'Choose Add to Home screen, or Install app.',
          'Confirm with Install or Add.',
        ],
        note: input.secure ? '' : insecureNote,
      };
    case 'chromium':
      return {
        kind: 'steps',
        steps: [
          'Open the browser menu.',
          'Choose Cast, save, and share.',
          'Choose Install page as app.',
        ],
        note: input.secure ? '' : insecureNote,
      };
    case 'edge':
      return {
        kind: 'steps',
        steps: [
          'Open the browser menu.',
          'Choose More tools, then Apps.',
          'Choose Install this site as an app.',
        ],
        note: input.secure ? '' : insecureNote,
      };
    case 'firefox':
      return input.windows
        ? {
            kind: 'steps',
            steps: ['Click the web apps icon in the address bar.', 'Choose Add to taskbar.'],
            note: 'Needs Firefox 143 or later. If the icon is missing, update Firefox.',
          }
        : {
            kind: 'unavailable',
            reason:
              'Firefox installs web apps on Windows only. Open this address in Chrome, Edge, or Safari to install it.',
          };
    default:
      return {
        kind: 'steps',
        steps: ['Open the browser menu.', 'Look for Install, Add to Home Screen, or Add to Dock.'],
        note: '',
      };
  }
}

export interface AbilityHelp {
  /**
   * `switch`: a setting in this browser turns it on. `address`: it needs a secure address.
   * `player`: only the player page can have it. `elsewhere`: this browser has no switch.
   */
  kind: 'switch' | 'address' | 'player' | 'elsewhere';
  text: string;
}

/** Abilities every browser withholds from a page loaded over plain http. */
const SECURE_ONLY = new Set<string>([
  'isolation.sharedMemory',
  'wasm.threads',
  'screen.pictureInPicture',
  'graphics.webgpu',
  'graphics.videoEncoder',
  'storage.files',
  'storage.persist',
  'storage.locks',
  'input.hid',
  'input.serial',
  'input.midi',
  'input.keyboardLock',
  'sound.worklet',
  'screen.wakeLock',
]);

/** Only Chrome and Edge on a computer offer these; nothing switches them on elsewhere. */
const CHROMIUM_DESKTOP_ONLY = new Set<string>(['input.hid', 'input.serial', 'input.keyboardLock']);

/** WebKit has no implementation of these at all, so Safari has no setting to point at. */
const NOT_IN_WEBKIT = new Set<string>([
  'input.hid',
  'input.serial',
  'input.midi',
  'input.keyboardLock',
]);

/** Whether this browser family has no implementation of the ability at all, so no setting or address brings it. */
function absentHere(id: string, browser: BrowserKind): boolean {
  if ((browser === 'safari' || browser === 'ios') && NOT_IN_WEBKIT.has(id)) return true;
  return CHROMIUM_DESKTOP_ONLY.has(id) && browser !== 'chromium' && browser !== 'edge';
}

/**
 * The exact name Safari shows under Feature Flags for each ability that has one, copied from
 * WebKit's `UnifiedWebPreferences.yaml` (`humanReadableName`). Most are on by default in
 * current Safari; the flag is only worth checking when a probe still says no.
 *
 * WebGPU is left out on purpose: Safari 26 and later have it on wherever the system supports it,
 * so pointing at the flag misleads; its advice is in `webgpu` below.
 */
export const SAFARI_FLAGS: Partial<Record<string, string>> = {
  'wasm.simd': 'WebAssembly SIMD',
  'wasm.relaxedSimd': 'WebAssembly Relaxed SIMD',
  'wasm.memory64': 'WebAssembly Memory64',
  'wasm.tailCalls': 'WebAssembly Tail Calls',
  'wasm.stackSwitching': 'JavaScript Promise Integration',
  'graphics.offscreenCanvas': 'OffscreenCanvas',
  'graphics.videoEncoder': 'WebCodecs Video API',
  'storage.files': 'File System API',
  'storage.persist': 'Storage API',
  'storage.locks': 'Web Locks API',
  'input.rumble': 'Gamepad.vibrationActuator support',
  'screen.wakeLock': 'Screen Wake Lock API',
  // Listed as a test feature: Safari Technology Preview may show it, Safari may not.
  'screen.pictureInPicture': 'Document Picture-in-Picture API',
};

function safariFlag(browser: 'safari' | 'ios', flag: string): string {
  return browser === 'ios'
    ? `Open Settings › Apps › Safari › Advanced › Feature Flags and turn on “${flag}”. Then close and reopen the app.`
    : `In Safari, open Settings › Advanced and tick “Show features for web developers”. Then open the Feature Flags tab and turn on “${flag}”. Quit and reopen Safari and the app from the Dock. Safari Technology Preview has its own, newer list.`;
}

/**
 * Whether the ability is held back only because this page is on plain http. False where this
 * browser family has no implementation at all, since a secure address would not bring it.
 */
export function needsSecureAddress(id: string, browser: BrowserKind): boolean {
  return SECURE_ONLY.has(id) && !absentHere(id, browser);
}

const experimental: Record<BrowserKind, string> = {
  chromium:
    'Update the browser first. If it is still missing, open chrome://flags, turn on Experimental WebAssembly, and restart the browser.',
  edge: 'Update the browser first. If it is still missing, open edge://flags, turn on Experimental WebAssembly, and restart the browser.',
  safari: 'Update Safari. Current Safari has this on, with no switch for it.',
  ios: 'Update iOS or iPadOS. Current Safari has this on, with no switch for it.',
  android:
    'Update the browser first. If it is still missing, open chrome://flags, turn on Experimental WebAssembly, and restart the browser.',
  firefox: 'Update Firefox first. If it is still missing, open about:config and search for “wasm”.',
  other: 'Update the browser. Newer versions add this.',
};

const webgpu: Record<BrowserKind, string> = {
  chromium:
    'Update the browser first. If it is still missing, open chrome://flags, search for WebGPU, turn it on, and restart the browser.',
  edge: 'Update the browser first. If it is still missing, open edge://flags, search for WebGPU, turn it on, and restart the browser.',
  // Safari 26 ships it switched on where the system supports it. Only an older Safari has it
  // behind the WebGPU feature flag, so the flag is mentioned for that case alone.
  safari:
    'Safari 26 and later have it on wherever macOS supports it, so update macOS and Safari first. If it is still missing on Safari 26 or later, this Mac does not offer it and no setting adds it. An older Safari lists it under Feature Flags as “WebGPU”.',
  ios: 'Safari on iOS and iPadOS 26 and later has it on wherever the device supports it, so update iOS or iPadOS first. If it is still missing on version 26 or later, this device does not offer it and no setting adds it. An older version lists it under Settings › Apps › Safari › Advanced › Feature Flags as “WebGPU”.',
  android:
    'Update the browser first. If it is still missing, open chrome://flags, search for WebGPU, turn it on, and restart the browser.',
  firefox:
    'Update Firefox first. If it is still missing, open about:config and turn on dom.webgpu.enabled.',
  other: 'Update the browser. Newer versions add this.',
};

/**
 * What to tell someone about a missing ability, or null when there is nothing useful to say
 * beyond "this browser does not have it".
 */
export function abilityHelp(
  id: FeatureId,
  input: { browser: BrowserKind; secure: boolean },
): AbilityHelp | null {
  const apple = input.browser === 'safari' || input.browser === 'ios';
  // Checked before the address: a secure address does not add what WebKit never built.
  if (apple && NOT_IN_WEBKIT.has(id))
    return {
      kind: 'elsewhere',
      text:
        id === 'input.midi'
          ? 'Safari does not have this, and no setting adds it. Chrome, Edge and Firefox on a computer do.'
          : 'Safari does not have this, and no setting adds it. Chrome and Edge on a computer do.',
    };
  if (!input.secure && needsSecureAddress(id, input.browser))
    return {
      kind: 'address',
      text: 'Needs a secure address. Open the server at an https address, or on the computer it runs on at http://localhost.',
    };
  // The library pages are not isolated, so these two always read as missing outside the player.
  if (id === 'isolation.sharedMemory' || id === 'wasm.threads')
    return {
      kind: 'player',
      text: 'Only the player switches this on, when a game starts. The player’s own “This browser” list shows whether it worked.',
    };
  const flag = SAFARI_FLAGS[id];
  if (apple && flag)
    return { kind: 'switch', text: safariFlag(input.browser as 'safari' | 'ios', flag) };
  if (apple && id.startsWith('wasm.')) return { kind: 'switch', text: experimental[input.browser] };
  if (CHROMIUM_DESKTOP_ONLY.has(id) && input.browser !== 'chromium' && input.browser !== 'edge')
    return {
      kind: 'elsewhere',
      text: 'Chrome and Edge on a computer have this. This browser has no setting for it.',
    };
  if (id === 'graphics.webgpu') return { kind: 'switch', text: webgpu[input.browser] };
  if (id.startsWith('wasm.')) return { kind: 'switch', text: experimental[input.browser] };
  return null;
}

export interface SecureSetup {
  /** The trust profile (Apple) or certificate (everything else), on this same origin. */
  profile: string;
  profileLabel: string;
  steps: string[];
  /** This page at the server's https address. */
  address: string;
  /**
   * The same page at other names the certificate covers, when the host in the bar is not one of
   * them. The server cannot know which of its names another device can reach, so these are
   * offered beside `address` rather than instead of it.
   */
  alternatives: string[];
  fingerprint: string;
}

/** A self-assigned address: usable only on the same link, and IPv6 ones need a zone browsers drop. */
function linkLocal(value: string): boolean {
  return value.startsWith('169.254.') || /^fe[89ab]/i.test(value);
}

/**
 * Covered names another device might reach, most likely first: a home-network IPv4 address, an
 * IPv6 address, then a `.local` name, then self-assigned (link-local) addresses. The `.local`
 * name comes from the server's own hostname, and a device that reached the server some other
 * way (a DNS alias, an address Docker publishes) may not resolve it, so it is not preferred
 * over an address the server actually holds.
 */
function fallbackHosts(covered: string[]): string[] {
  const loopback = (value: string) =>
    value === 'localhost' || value === '::1' || value.startsWith('127.');
  const rank = (value: string) => {
    if (linkLocal(value)) return value.includes(':') ? 4 : 3;
    if (value.endsWith('.local')) return 2;
    return value.includes(':') ? 1 : /^[0-9.]+$/.test(value) ? 0 : 2;
  };
  return covered
    .filter((value) => !loopback(value))
    .map((value, index) => ({ value, index }))
    .sort((a, b) => rank(a.value) - rank(b.value) || a.index - b.index)
    .map(({ value }) => value);
}

/**
 * The host to open the secure address at: the one in the bar when the certificate covers it (or
 * the server does not say what it covers), otherwise the likeliest covered name (see
 * `fallbackHosts`). Browsers report IPv6 hosts in brackets; the result has none.
 */
export function secureHostname(current: string, covered?: string[]): string {
  const bare = current.replace(/^\[|\]$/g, '').toLowerCase();
  if (!covered?.length || covered.includes(bare)) return bare;
  return fallbackHosts(covered)[0] ?? bare;
}

/**
 * Steps to trust the server's local certificate and move to its https address, or null when
 * the page is already secure or the server offers no secure address. The host stays the one in
 * the bar when the certificate covers it; see secureHostname.
 */
export function secureSetup(input: {
  browser: BrowserKind;
  secure: boolean;
  access?: {
    port: number;
    profilePath: string;
    certificatePath: string;
    fingerprint: string;
    names?: string[];
  } | null;
  location?: BrowserScope['location'];
}): SecureSetup | null {
  const { access, location } = input;
  if (input.secure || !access || !location || location.protocol !== 'http:') return null;
  const name = secureHostname(location.hostname, access.names);
  const at = (value: string) =>
    `https://${value.includes(':') ? `[${value}]` : value}:${access.port}${location.pathname}${location.search ?? ''}${location.hash ?? ''}`;
  const address = at(name);
  const bare = location.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  // When the bar's host is not covered, the chosen name is a guess; offer the other likely ones.
  const alternatives =
    access.names?.length && !access.names.includes(bare)
      ? fallbackHosts(access.names)
          .filter((value) => value !== name && !linkLocal(value))
          .slice(0, 3)
          .map(at)
      : [];
  const apple = input.browser === 'ios' || input.browser === 'safari';
  const steps =
    input.browser === 'ios'
      ? [
          'Tap Allow, then open Settings and tap Profile Downloaded. Tap Install.',
          'Open Settings › General › About › Certificate Trust Settings and turn on the switch for this server.',
        ]
      : input.browser === 'safari'
        ? [
            'Double-click the downloaded profile, then open System Settings › General › Device Management (Privacy & Security › Profiles on older macOS) and install it.',
          ]
        : input.browser === 'android'
          ? [
              'Open Settings › Security › Encryption & credentials › Install a certificate › CA certificate and pick the downloaded file.',
            ]
          : input.browser === 'firefox'
            ? [
                'Open Settings › Privacy & Security › Certificates › View Certificates › Authorities › Import and pick the downloaded file. Tick “Trust this CA to identify websites”.',
              ]
            : [
                'Open the downloaded file and add it to your system’s trusted root certificates (Keychain Access on a Mac, “Trusted Root Certification Authorities” on Windows).',
              ];
  return {
    profile: apple ? access.profilePath : access.certificatePath,
    profileLabel: apple ? 'Download the trust profile.' : 'Download the certificate.',
    steps,
    address,
    alternatives,
    fingerprint: access.fingerprint,
  };
}
