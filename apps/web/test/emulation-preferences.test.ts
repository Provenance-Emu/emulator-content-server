import assert from 'node:assert/strict';
import test from 'node:test';
import { allowed, checkEmulationOptions, setAllowed } from '../src/lib/emulation-preferences.js';

test('per-device limits preserve defaults and block oversized discs and threaded launches independently', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
    },
  });
  try {
    assert.ok(allowed('threads'));
    checkEmulationOptions('dolphin-wasm-esm');
    checkEmulationOptions('libretro', 1024 ** 3);
    assert.ok(setAllowed('threads', false));
    assert.throws(() => checkEmulationOptions('dolphin-wasm-esm'), /threaded/);
    checkEmulationOptions('libretro', 1024 ** 3);
    assert.ok(setAllowed('largeDiscs', false));
    checkEmulationOptions('libretro', 512 * 1024 ** 2);
    assert.throws(() => checkEmulationOptions('libretro', 512 * 1024 ** 2 + 1), /512 MiB/);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
