/** Reviewed inputs for republishing pinned libretro pairs. Data only. */

/** Where each core's source lives. A wrong entry cannot resolve a revision, so it mirrors nothing. */
export const coreRepositories = {
  DoubleCherryGB: 'TimOelrichs/doublecherryGB-libretro',
  bk: 'libretro/bk-emulator',
  chailove: 'libretro/libretro-chailove',
  clownmdemu: 'Clownacy/clownmdemu-libretro',
  fbalpha2012: 'libretro/fbalpha2012',
  fbalpha2012_neogeo: 'libretro/fbalpha2012_neogeo',
  freechaf: 'libretro/FreeChaF',
  gambatte: 'libretro/gambatte-libretro',
  gearboy: 'drhelius/Gearboy',
  gearcoleco: 'drhelius/Gearcoleco',
  geargrafx: 'drhelius/Geargrafx',
  gearsystem: 'drhelius/Gearsystem',
  genesis_plus_gx: 'libretro/Genesis-Plus-GX',
  genesis_plus_gx_wide: 'libretro/Genesis-Plus-GX-Wide',
  handy: 'libretro/libretro-handy',
  jaxe: 'kurtjd/jaxe',
  lutro: 'libretro/libretro-lutro',
  mame2000: 'libretro/mame2000-libretro',
  mame2003: 'libretro/mame2003-libretro',
  mame2003_plus: 'libretro/mame2003-plus-libretro',
  mednafen_lynx: 'libretro/beetle-lynx-libretro',
  mednafen_ngp: 'libretro/beetle-ngp-libretro',
  mednafen_vb: 'libretro/beetle-vb-libretro',
  mednafen_wswan: 'libretro/beetle-wswan-libretro',
  mgba: 'libretro/mgba',
  mu: 'libretro/Mu',
  neocd: 'libretro/neocd_libretro',
  nestopia: 'libretro/nestopia',
  numero: 'nbarkhina/numero',
  o2em: 'libretro/libretro-o2em',
  opera: 'libretro/opera-libretro',
  pcsx_rearmed: 'libretro/pcsx_rearmed',
  picodrive: 'libretro/picodrive',
  pocketcdg: 'libretro/libretro-pocketcdg',
  prboom: 'libretro/libretro-prboom',
  quasi88: 'libretro/quasi88-libretro',
  quicknes: 'libretro/QuickNES_Core',
  retro8: 'Jakz/retro8',
  snes9x: 'libretro/snes9x',
  snes9x2005: 'libretro/snes9x2005',
  snes9x2010: 'libretro/snes9x2010',
  tamalibretro: 'celerizer/tamalibretro',
  tgbdual: 'libretro/tgbdual-libretro',
  theodore: 'Zlika/theodore',
  tia: 'warmenhoven/tia',
  tic80: 'nesbox/TIC-80',
  vaporspec: 'minkcv/vm',
  vecx: 'libretro/libretro-vecx',
  vice_x128: 'libretro/vice-libretro',
  vice_x64: 'libretro/vice-libretro',
  vice_x64sc: 'libretro/vice-libretro',
  vice_xpet: 'libretro/vice-libretro',
  vice_xplus4: 'libretro/vice-libretro',
  vice_xscpu64: 'libretro/vice-libretro',
  vice_xvic: 'libretro/vice-libretro',
  wasm4: 'aduros/wasm4',
};

/**
 * Cores whose pin says GPLv2 and whose own source was read to see whether it allows a later
 * version. 'or-later' may be combined with the GPLv3 frontend; 'only' is held back until the
 * owner decides. 'unclear' and unlisted cores are held back too. Reviewed 2026-12-11 from the
 * licence headers at the linked revisions.
 */
export const gplv2Review = {
  pcsx_rearmed: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/pcsx_rearmed/blob/739260736b4d6ab22921ffd2391762476199c434/libpcsxcore/psxinterpreter.c',
  },
  tgbdual: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/tgbdual-libretro/blob/0392c9c469e653205e471114c7949c07c83bfce9/gb_core/gb.cpp',
  },
  nestopia: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/nestopia/blob/42058b8d0dd3f1cad84dce3ada9cc42724b57e69/source/core/NstApu.cpp',
  },
  mednafen_pce_fast: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/beetle-pce-fast-libretro/blob/2e08e70fdb558ad865b738d48ffab5b03c4716e7/mednafen/pce_fast/vdc.c',
  },
  mednafen_lynx: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/beetle-lynx-libretro/blob/fcdefcfb3c11d6d2e71be076a5d3df2e88ab73ed/mednafen/state.cpp',
    note: 'The Handy files inside are zlib-style, which either GPL version accepts.',
  },
  mednafen_ngp: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/beetle-ngp-libretro/blob/a50d5ac288a81f2104ddf43195a4efdd15c72227/mednafen/ngp/flash.c',
  },
  mednafen_wswan: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/beetle-wswan-libretro/blob/4b01295838ea89e3f1355bbe4cb5cf98aa6108cd/mednafen/wswan/gfx.c',
  },
  mednafen_vb: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/beetle-vb-libretro/blob/3d8052cfee21bf3987545edc684c37f150155d4f/mednafen/vb/vip.c',
  },
  jumpnbump: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/jumpnbump-libretro/blob/2cc840155ce4bf42b2e9e0ef3854b32d534e607e/gfx.c',
  },
  tamalibretro: {
    terms: 'or-later',
    evidence:
      'https://github.com/celerizer/tamalib/blob/96e31ace1d6f942a1ac8c76cf20e1f92c56b7251/cpu.c',
  },
  vice_x128: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  vice_x64: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  vice_x64sc: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  vice_xpet: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  vice_xplus4: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  vice_xscpu64: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  vice_xvic: {
    terms: 'or-later',
    evidence:
      'https://github.com/libretro/vice-libretro/blob/9dba3735d988a857a596cabcc0281ad20bcc90e4/vice/src/main.c',
  },
  gambatte: {
    terms: 'only',
    evidence:
      'https://github.com/libretro/gambatte-libretro/blob/b14881d382d251c75dcf465ccc9e0f1e1bb39ca9/libgambatte/src/cpu.h',
  },
  minivmac: {
    terms: 'only',
    evidence:
      'https://github.com/libretro/libretro-minivmac/blob/babdf7b53d361a7225858b68a8a64efe8b06f5e5/minivmac/src/ADBEMDEV.c',
  },
  prboom: {
    terms: 'unclear',
    evidence:
      'https://github.com/libretro/libretro-prboom/blob/ab781e69a8bdb1e8b086df960b09a786f69850f1/src/udmf.c',
    note: 'Doom code allows later versions; one file says GPLv2 alone and the Heretic and Hexen files carry no licence header.',
  },
  vba_next: {
    terms: 'unclear',
    evidence:
      'https://github.com/libretro/vba-next/blob/3368846492beb2632d8d6b013582abb3b720689e/src/types.h',
    note: 'Only one header states a version; the main emulation files carry none.',
  },
  DoubleCherryGB: {
    terms: 'unclear',
    evidence:
      'https://github.com/TimOelrichs/doublecherryGB-libretro/blob/054a95bef19247c14202102583f574f14129f7b3/gb_core/linkcable/gameboy_printer.cpp',
    note: 'One file is GPLv2 with no later clause; the README says GPLv3 and the licence file is AGPLv3.',
  },
  numero: {
    terms: 'unclear',
    evidence:
      'https://github.com/nbarkhina/numero/blob/c0b07a39782feafebcde0c8ccfa91fc92732c999/LICENSE',
    note: 'No source file carries a header; the only statement is in the licence file.',
  },
};

/** Licence strings as libretro's core-info records them. */
export function licenceGroup(licence) {
  if (/non-?commercial|^MAME\b|\bNC\b/i.test(licence)) return 'non-commercial';
  if (/GPL|MPL/i.test(licence)) return 'copyleft';
  return 'permissive';
}

/** True when the pin names GPL version 2 without saying a later version is allowed. */
export function needsGplv2Review(licence) {
  return licence.split(/[|/]| and /).some((part) => /^\s*GPL-?v?2(?:\.0)?\s*$/i.test(part));
}
