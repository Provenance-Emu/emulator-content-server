export type EmulationOption = 'largeDiscs' | 'threads';
const key = (option: EmulationOption) => `ecs.player.${option}`;

// Preserve existing playback when no preference was saved, including private windows.
export function allowed(option: EmulationOption): boolean {
  try {
    return globalThis.localStorage.getItem(key(option)) !== 'off';
  } catch {
    return true;
  }
}

export function setAllowed(option: EmulationOption, value: boolean): boolean {
  try {
    globalThis.localStorage.setItem(key(option), value ? 'on' : 'off');
    return true;
  } catch {
    return false;
  }
}

export function checkEmulationOptions(runtime: string, inMemoryDiscBytes = 0) {
  if (runtime === 'dolphin-wasm-esm' && !allowed('threads'))
    throw new Error('Enable threaded emulators in Settings › This browser to play this game.');
  if (inMemoryDiscBytes > 512 * 1024 ** 2 && !allowed('largeDiscs'))
    throw new Error('Enable large discs in Settings › This browser to load more than 512 MiB.');
}
