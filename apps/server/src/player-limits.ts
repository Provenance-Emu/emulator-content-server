/** Bound for the list of emulators offered to install. */
export const MAX_PLAYER_CATALOG_ENTRIES = 256;
/**
 * Bounds for an installed collection; individual resource/package bounds stay stricter.
 * An owner may install everything that is offered, so the count follows the offered list.
 * Installed files are held in memory, so the byte bound is the one that protects the server.
 */
export const MAX_PLAYER_PROFILES = MAX_PLAYER_CATALOG_ENTRIES;
export const MAX_PLAYER_SNAPSHOT_BYTES = 512 * 1024 * 1024;
