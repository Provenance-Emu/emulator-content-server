/** Bound for the list of emulators offered to install. */
export const MAX_PLAYER_CATALOG_ENTRIES = 256;
/**
 * Bounds for an installed collection; individual resource/package bounds stay stricter.
 * An owner may install everything that is offered, so the count follows the offered list.
 */
export const MAX_PLAYER_PROFILES = MAX_PLAYER_CATALOG_ENTRIES;
/**
 * Installed emulator files stay on disk and are read one at a time, so this bounds disk use and
 * the checking done at startup, not memory.
 */
export const MAX_PLAYER_INSTALLED_BYTES = 2 * 1024 * 1024 * 1024;
