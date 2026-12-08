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

const experimental: Record<BrowserKind, string> = {
  chromium:
    'Update the browser first. If it is still missing, open chrome://flags, turn on Experimental WebAssembly, and restart the browser.',
  edge: 'Update the browser first. If it is still missing, open edge://flags, turn on Experimental WebAssembly, and restart the browser.',
  safari:
    'Update Safari first. If it is still missing, open Safari › Settings › Advanced, tick Show features for web developers, then look for it under Feature Flags.',
  ios: 'Update iOS first. If it is still missing, open Settings › Apps › Safari › Advanced › Feature Flags and look for it there.',
  android:
    'Update the browser first. If it is still missing, open chrome://flags, turn on Experimental WebAssembly, and restart the browser.',
  firefox: 'Update Firefox first. If it is still missing, open about:config and search for “wasm”.',
  other: 'Update the browser. Newer versions add this.',
};

const webgpu: Record<BrowserKind, string> = {
  chromium:
    'Update the browser first. If it is still missing, open chrome://flags, search for WebGPU, turn it on, and restart the browser.',
  edge: 'Update the browser first. If it is still missing, open edge://flags, search for WebGPU, turn it on, and restart the browser.',
  // Safari 26 ships it switched on; an older Safari has no dependable switch for it.
  safari: 'Safari 26 and later have it. Update macOS or Safari to get it.',
  ios: 'iOS 26 and later have it. Update iOS or iPadOS to get it.',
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
  if (!input.secure && SECURE_ONLY.has(id))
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
  if (CHROMIUM_DESKTOP_ONLY.has(id) && input.browser !== 'chromium' && input.browser !== 'edge')
    return {
      kind: 'elsewhere',
      text: 'Chrome and Edge on a computer have this. This browser has no setting for it.',
    };
  if (id === 'graphics.webgpu') return { kind: 'switch', text: webgpu[input.browser] };
  if (id.startsWith('wasm.')) return { kind: 'switch', text: experimental[input.browser] };
  return null;
}
