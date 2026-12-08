/**
 * Chrome, Edge and Android browsers announce that the page can be installed with one event,
 * usually before any screen is ready to show it. This keeps the offer until someone asks.
 */
import { type Readable, writable } from 'svelte/store';

interface InstallOffer extends Event {
  prompt(): Promise<unknown>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface InstallPrompt {
  /** True while the browser has an install offer waiting. */
  available: Readable<boolean>;
  /** Shows the browser's own install dialog. Resolves true when it was accepted. */
  accept(): Promise<boolean>;
}

export function watchInstallPrompt(target: Pick<Window, 'addEventListener'>): InstallPrompt {
  let offer: InstallOffer | null = null;
  const available = writable(false);
  target.addEventListener('beforeinstallprompt', (event) => {
    // Without this Chrome on Android shows its own banner over the page.
    event.preventDefault();
    offer = event as InstallOffer;
    available.set(true);
  });
  target.addEventListener('appinstalled', () => {
    offer = null;
    available.set(false);
  });
  return {
    available,
    async accept() {
      const current = offer;
      if (!current) return false;
      // An offer can be shown once.
      offer = null;
      available.set(false);
      await current.prompt();
      return (await current.userChoice)?.outcome === 'accepted';
    },
  };
}

let shared: InstallPrompt | undefined;
/** This page's install offer. Call once at startup so the event is not missed. */
export function installPrompt(): InstallPrompt {
  shared ??= watchInstallPrompt(window);
  return shared;
}
