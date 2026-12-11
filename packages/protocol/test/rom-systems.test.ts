import assert from 'node:assert/strict';
import test from 'node:test';
import { detectRomSystem, isRomExtension } from '../src/index.js';

test('a file type only one system uses names that system anywhere', () => {
  for (const [file, system] of [
    ['Games/maze.ch8', 'chip8'],
    ['celeste.p8', 'pico8'],
    ['Loose/game.uze', 'uzebox'],
    ['ball.mgw', 'gameandwatch'],
    ['cart.chf', 'channelf'],
    ['game.arduboy', 'arduboy'],
  ] as const) {
    assert.equal(detectRomSystem(file).systemId, `com.provenance.${system}`, file);
    assert.ok(isRomExtension(file), file);
  }
});

test('a shared file type is a game only inside a folder named for its system', () => {
  for (const [file, system] of [
    ['WASM-4/snake.wasm', 'wasm4'],
    ['MicroW8/demo.wasm', 'microw8'],
    ['Tamagotchi/tama.b', 'tamagotchi'],
    ["Jump 'n Bump/levels.dat", 'jumpnbump'],
    ['Lutro/game.lua', 'lutro'],
    ['Arduboy/game.hex', 'arduboy'],
    ['Thomson - MOTO/game.fd', 'thomson'],
    ['DICE Arcade/pong.dmy', 'dice'],
  ] as const) {
    const detected = detectRomSystem(file);
    assert.equal(detected.systemId, `com.provenance.${system}`, file);
    assert.equal(detected.basis, 'folder', file);
    assert.ok(isRomExtension(file), file);
  }
  for (const file of [
    'module.wasm',
    'Downloads/module.wasm',
    'Tools/script.lua',
    'firmware.hex',
    'Nintendo - NES/notes.lua',
    'WASM-4/readme.lua',
  ])
    assert.equal(isRomExtension(file), false, file);
});

test('the other Commodore computers do not take Commodore 64 files', () => {
  assert.equal(detectRomSystem('game.d64').systemId, 'com.provenance.c64');
  assert.equal(detectRomSystem('Commodore 64/game.d64').systemId, 'com.provenance.c64');
  assert.equal(detectRomSystem('Commodore - VIC-20/game.d64').systemId, 'com.provenance.vic20');
  assert.equal(detectRomSystem('Commodore - VIC-20/cart.a0').systemId, 'com.provenance.vic20');
  assert.equal(detectRomSystem('Commodore - Plus-4/game.prg').systemId, 'com.provenance.plus4');
  assert.equal(detectRomSystem('Commodore - 128/game.d81').systemId, 'com.provenance.c128');
  assert.equal(detectRomSystem('Commodore - PET/game.prg').systemId, 'com.provenance.pet');
});

test('file types other systems already used keep their meaning', () => {
  assert.equal(detectRomSystem('game.vec').systemId, 'com.provenance.vectrex');
  assert.equal(detectRomSystem('game.gb').systemId, 'com.provenance.gb');
  assert.equal(detectRomSystem('MSX/game.cas').systemId, 'com.provenance.msx');
  assert.equal(detectRomSystem('Philips P2000T/game.cas').systemId, 'com.provenance.p2000t');
  assert.equal(detectRomSystem('NEC - PC-88/disk.d88').systemId, 'com.provenance.pc88');
  assert.equal(detectRomSystem('Sharp - X1/disk.d88').systemId, 'com.provenance.x1');
});

test('a short folder name inside another system keeps that system', () => {
  for (const [file, system] of [
    ['Commodore 64/Pet Games/a.d64', 'c64'],
    ['MSX/Pet/a.rom', 'msx'],
    ['Roms/MAME/dice/a.zip', 'mame'],
    ['mame/x1/a.zip', 'mame'],
    ['Music/Karaoke/a.sap', 'music'],
  ] as const)
    assert.equal(detectRomSystem(file).systemId, `com.provenance.${system}`, file);
  assert.equal(detectRomSystem('Roms/Atari 8-bit/X1/a.xex').systemId, null);
});
