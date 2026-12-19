import { writable } from 'svelte/store';

export type DesktopStatus = {
  installed: string | null;
  channel: 'nightly' | 'release' | 'disabled';
  phase:
    | 'disabled'
    | 'checking'
    | 'current'
    | 'downloading'
    | 'verifying'
    | 'installing'
    | 'restarting'
    | 'failed';
  failedAt?: 'checking' | 'downloading' | 'verifying' | 'installing' | null;
  checked: number | null;
};

const releases = 'https://github.com/Provenance-Emu/emulator-content-server/releases';

export function desktopView(status: DesktopStatus) {
  const failures = {
    checking: 'Could not check the update feed.',
    downloading: 'Could not download the new build.',
    verifying: 'The download failed signature verification. It was not installed.',
    installing: 'Could not replace the app. Check disk space and installation permissions.',
  };
  const messages = {
    disabled:
      'The signed updater is unavailable in this build. Install a signed desktop build to receive updates.',
    checking: 'Checking for updates…',
    current: 'Your desktop app is up to date.',
    downloading: 'Downloading the update…',
    verifying: 'Verifying the signature…',
    installing: 'Installing the update…',
    restarting: 'Update installed. Restarting…',
    failed: `${failures[status.failedAt ?? 'checking']} The app will try again in ten minutes.`,
  };
  return {
    ...status,
    message: messages[status.phase],
    canCheck: status.phase === 'current' || status.phase === 'failed',
    release: status.channel === 'nightly' ? `${releases}/tag/nightly` : releases,
    build: status.installed?.startsWith('v') ? status.installed : status.installed?.slice(0, 12),
  };
}

// Read the native worker's state, never infer it from a separate list of GitHub assets.
export function createDesktopUpdates(read: (check: boolean) => Promise<DesktopStatus>) {
  const view = writable<ReturnType<typeof desktopView> | null | undefined>(undefined);
  let timer: ReturnType<typeof setTimeout>;
  let active = false;
  let generation = 0;
  async function refresh(check = false) {
    clearTimeout(timer);
    const id = ++generation;
    let delay = 15000;
    try {
      const result = desktopView(await read(check));
      if (!active || id !== generation) return;
      view.set(result);
      if (result.phase === 'disabled') return;
      if (!result.canCheck) delay = 1000;
    } catch {
      if (!active || id !== generation) return;
      view.set(null);
    }
    timer = setTimeout(() => void refresh(), delay);
  }
  return {
    subscribe: view.subscribe,
    check: () => refresh(true),
    start() {
      active = true;
      void refresh();
      return () => {
        active = false;
        generation++;
        clearTimeout(timer);
      };
    },
  };
}
