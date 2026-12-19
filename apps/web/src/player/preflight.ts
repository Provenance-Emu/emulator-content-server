import type { Item, Manifest, ManifestFile, SourceFile } from '@ecs/client';
import { checkEmulationOptions } from '../lib/emulation-preferences.js';
import {
  archiveContentExtensions,
  extractPlayerSevenZip,
  extractPlayerZip,
  supportsContentName,
} from './archive.js';
import {
  CHUNKED_CONTENT_LIMIT,
  CHUNKED_FROM_BYTES,
  chunkSink,
  contentLimit,
  type PlayerContentChunks,
  readsInPieces,
} from './content-chunks.js';
import type { PlayerClient, PlayerSelection, StartOptions } from './controller.js';
import { MAX_CUE_BYTES } from './cue.js';
import { prepareCueMedia } from './cue-media.js';
import { cachePlayerDisk, type PlayerDiskFile } from './disk-cache.js';
import { collectFirmware } from './firmware.js';
import {
  type BrowserCore,
  contentExtensions,
  dreamcastVmuBytes,
  isDreamcastCore,
  profileIdentity,
  usesDreamcastVmu,
  validateProfile,
} from './runtime.js';
import { stateCompatibility } from './states.js';
export const SAVE_LIMIT = 64 * 1024 * 1024;

export async function allItems(client: Pick<PlayerClient, 'libraries' | 'items'>): Promise<Item[]> {
  const items: Item[] = [];
  const libraryCursors = new Set<string>();
  let libraryCursor: string | undefined;
  do {
    const libraries = await client.libraries(libraryCursor);
    for (const library of libraries.items) {
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.items({ libraryId: library.id, limit: 100, cursor });
        items.push(...page.items);
        cursor = page.nextCursor ?? undefined;
        if (cursor && cursors.has(cursor)) throw new Error('Item listing did not advance');
        if (cursor) cursors.add(cursor);
      } while (cursor);
    }
    libraryCursor = libraries.nextCursor ?? undefined;
    if (libraryCursor && libraryCursors.has(libraryCursor))
      throw new Error('Library listing did not advance');
    if (libraryCursor) libraryCursors.add(libraryCursor);
  } while (libraryCursor);
  return items;
}

/** Reports how much of the game has arrived, at most a few times a second. */
function downloadProgress(options: StartOptions, size: number) {
  let last = 0;
  return (received: number, total: number | null) => {
    const whole = total ?? size;
    if (!whole || (Date.now() - last < 250 && received < whole)) return;
    last = Date.now();
    options.progress?.(`Getting the game… ${Math.min(100, Math.floor((received / whole) * 100))}%`);
  };
}

const megabytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

/** Says why a file cannot be loaded, with both sizes, before any of it is downloaded. */
function bounded(size: number, limit: number): void {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('This file is empty.');
  if (size > limit)
    throw new Error(
      `This file is ${megabytes(size)}. This emulator can load up to ${megabytes(limit)} in the browser, so it cannot be played here yet.`,
    );
}
function selectedSave(
  manifest: Manifest | null,
  id: string | undefined,
  kind: string,
  compatible: boolean | undefined,
): ManifestFile | undefined {
  if (!id) return;
  if (!compatible)
    throw new Error('Confirm this save is compatible with the selected emulator build first');
  const file = manifest?.files.find((entry) => entry.id === id && entry.kind === kind);
  if (!file) throw new Error('The selected save does not belong to this target item');
  bounded(file.size, SAVE_LIMIT);
  return file;
}

export interface PreparedPlayer {
  core: BrowserCore;
  contentExtension: string;
  item: Item | null;
  revision: number | null;
  content: Uint8Array<ArrayBuffer>;
  disk?: PlayerDiskFile;
  /** A large disc held in pieces; `content` is empty when this is set. */
  chunks?: PlayerContentChunks;
  contentFiles?: { path: string; bytes: Uint8Array<ArrayBuffer> }[];
  firmware?: Awaited<ReturnType<typeof collectFirmware>>;
  battery?: { file: ManifestFile; bytes: Uint8Array<ArrayBuffer> };
  state?: { file: ManifestFile; bytes: Uint8Array<ArrayBuffer> };
}
export async function preparePlayer(
  client: PlayerClient,
  selection: PlayerSelection,
  options: StartOptions,
): Promise<PreparedPlayer> {
  if (!(await client.capabilities()).features.webPlayback)
    throw new Error(
      'Browser playback is unavailable. Ask the operator to configure an emulator profile.',
    );
  options.signal?.throwIfAborted();
  const core = options.profileId
    ? await client.playerProfile?.(options.profileId)
    : await client.playerCore();
  if (!core) throw new Error('Selected emulator profile is unavailable'); // Access gate before any operator code.
  validateProfile(core);
  checkEmulationOptions(core.runtime);
  if (options.expectedProfile && profileIdentity(options.expectedProfile) !== profileIdentity(core))
    throw new Error('Emulator profile changed; reload before starting');
  const item = selection.itemId
    ? (await allItems(client)).find((entry) => entry.id === selection.itemId)
    : null;
  if (selection.itemId && !item) throw new Error('Selected target item is unavailable');
  if (item && !core.systems.includes(item.systemIdentifier))
    throw new Error('Selected item system is not supported by this core');
  let manifest: Manifest | null = null;
  if (item) {
    manifest = await client.manifest(item.id);
    if (
      manifest.itemId !== item.id ||
      !Number.isSafeInteger(manifest.revision) ||
      manifest.revision < 1
    )
      throw new Error('Invalid target manifest');
  }
  let content = new Uint8Array() as Uint8Array<ArrayBuffer>;
  let disk: PlayerDiskFile | undefined;
  let chunks: PlayerContentChunks | undefined;
  /**
   * Flycast reads a CHD or CDI by seeking in it, so a large one is held in pieces instead of
   * one buffer. Archives and track groups keep the ordinary path and its limit.
   */
  const inPieces = (extension: string, size: number) =>
    readsInPieces(core.id, `game.${extension}`) &&
    size > Math.min(CHUNKED_FROM_BYTES, core.maxContentBytes);
  const collectPieces = async (kind: 'asset' | 'source', id: string, size: number) => {
    const download =
      kind === 'asset' ? client.downloadTo?.bind(client) : client.downloadSourceTo?.bind(client);
    if (!download) throw new Error('This client cannot download a large disc in pieces');
    bounded(size, CHUNKED_CONTENT_LIMIT);
    const pieces = chunkSink(size);
    await download(id, pieces.sink, {
      maxBytes: CHUNKED_CONTENT_LIMIT,
      signal: options.signal,
      onProgress: downloadProgress(options, size),
    });
    return pieces.result();
  };
  const stageDisk = options.stageDisk ?? cachePlayerDisk;
  const stage = async (kind: 'asset' | 'source', id: string, size: number) => {
    const download =
      kind === 'asset' ? client.downloadTo?.bind(client) : client.downloadSourceTo?.bind(client);
    if (!download) throw new Error('This client does not support disk-backed disc downloads');
    let lastProgress = -Infinity;
    return stageDisk(
      size,
      (sink) =>
        download(id, sink, {
          maxBytes: core.maxContentBytes,
          signal: options.signal,
          onProgress(received, total) {
            if (Date.now() - lastProgress >= 500 || received === total) {
              lastProgress = Date.now();
              options.log?.(
                `Preparing disc: ${Math.floor(received / 1024 ** 2)} / ${Math.ceil(size / 1024 ** 2)} MiB`,
              );
              options.progress?.(
                `Getting the game… ${Math.min(100, Math.floor((received / size) * 100))}%`,
              );
            }
          },
        }),
      { signal: options.signal },
    );
  };
  try {
    let contentExtension = '';
    let sources: SourceFile[] | undefined;
    let selectedSource: SourceFile | undefined;
    let contentFiles: PreparedPlayer['contentFiles'];
    if (selection.kind === 'asset') {
      const file = manifest?.files.find(
        (entry) => entry.id === selection.assetId && entry.kind === 'rom',
      );
      if (!file || !supportsContentName(core, file.relativePath))
        throw new Error('Select a game file supported by this emulator');
      contentExtension = file.relativePath.split('.').at(-1)?.toLowerCase() ?? '';
      if (readsInPieces(core.id, file.relativePath)) checkEmulationOptions(core.runtime, file.size);
      bounded(
        file.size,
        ['cue', 'gdi'].includes(contentExtension)
          ? Math.min(MAX_CUE_BYTES, core.maxContentBytes)
          : contentLimit(core, file.relativePath),
      );
      if (['cue', 'gdi'].includes(contentExtension)) {
        const media = await prepareCueMedia(
          client,
          {
            kind: 'asset',
            id: file.id,
            relativePath: file.relativePath,
            size: file.size,
            members: (manifest?.files ?? [])
              .filter((entry) => entry.kind === 'rom')
              .map((entry) => ({
                id: entry.id,
                relativePath: entry.relativePath,
                size: entry.size,
              })),
          },
          core.maxContentBytes,
          options.signal,
        );
        content = media.content;
        contentFiles = media.files;
      } else if (
        contentExtension !== '7z' &&
        core.runtime === 'dolphin-wasm-esm' &&
        file.size > 32 * 1024 ** 2
      )
        disk = await stage('asset', file.id, file.size);
      else if (inPieces(contentExtension, file.size))
        chunks = await collectPieces('asset', file.id, file.size);
      else {
        bounded(file.size, core.maxContentBytes);
        content = (
          await client.collect(file.id, {
            maxBytes: core.maxContentBytes,
            signal: options.signal,
            onProgress: downloadProgress(options, file.size),
          })
        ).bytes;
      }
    } else {
      sources = (await client.sources()).items;
      const source = sources.find((entry) => entry.id === selection.sourceId);
      selectedSource = source;
      if (source?.availability !== 'local')
        throw new Error(
          'Source is unavailable, offline, evicted or unknown. Download it on the server first.',
        );
      if (
        ((source.groupFileCount ?? 1) > 1 && !/\.(cue|gdi)$/i.test(source.name)) ||
        source.groupError ||
        source.kind !== 'rom' ||
        !supportsContentName(core, source.name) ||
        !source.systemId ||
        !core.systems.includes(source.systemId)
      )
        throw new Error('Source is not a supported game file or CUE or GDI group');
      if (
        item &&
        (!source.libraryId ||
          item.libraryId !== source.libraryId ||
          item.systemIdentifier !== source.systemId)
      )
        throw new Error('Select an explicit target in the source library and system');
      contentExtension = source.name.split('.').at(-1)?.toLowerCase() ?? '';
      if (readsInPieces(core.id, source.name)) checkEmulationOptions(core.runtime, source.size);
      bounded(
        source.size,
        ['cue', 'gdi'].includes(contentExtension)
          ? Math.min(MAX_CUE_BYTES, core.maxContentBytes)
          : contentLimit(core, source.name),
      );
      if (['cue', 'gdi'].includes(contentExtension)) {
        const media = await prepareCueMedia(
          client,
          { kind: 'source', id: source.id, relativePath: source.name, size: source.size },
          core.maxContentBytes,
          options.signal,
        );
        content = media.content;
        contentFiles = media.files;
      } else if (
        contentExtension !== '7z' &&
        core.runtime === 'dolphin-wasm-esm' &&
        source.size > 32 * 1024 ** 2
      )
        disk = await stage('source', source.id, source.size);
      else if (inPieces(contentExtension, source.size))
        chunks = await collectPieces('source', source.id, source.size);
      else {
        bounded(source.size, core.maxContentBytes);
        content = (
          await client.collectSource(source.id, {
            maxBytes: core.maxContentBytes,
            signal: options.signal,
            onProgress: downloadProgress(options, source.size),
          })
        ).bytes;
      }
    }
    const system = item?.systemIdentifier ?? selectedSource?.systemId ?? null;
    const dreamcast = system === 'com.provenance.dreamcast' && isDreamcastCore(core);
    if (
      contentExtension === '7z' ||
      (contentExtension === 'zip' && dreamcast) ||
      (contentExtension === 'zip' && !contentExtensions(core).includes('zip'))
    ) {
      const extract = contentExtension === '7z' ? extractPlayerSevenZip : extractPlayerZip;
      const extracted = await extract(
        content,
        dreamcast
          ? contentExtensions(core).filter((extension) => ['elf', 'chd', 'cdi'].includes(extension))
          : archiveContentExtensions(core),
        core.maxContentBytes,
        options.signal,
      );
      content = extracted.bytes;
      contentExtension = extracted.extension;
    }
    if (chunks) bounded(chunks.size, CHUNKED_CONTENT_LIMIT);
    else bounded(disk?.file.size ?? content.byteLength, core.maxContentBytes);
    if (
      core.id === 'org.libretro.prboom' &&
      ![0x49, 0x57, 0x41, 0x44].every((byte, index) => content[index] === byte)
    )
      throw new Error('Choose a standalone Doom IWAD. Add-on WADs require their base game.');

    if (core.saveCompletion === 'none' && (options.batteryAssetId || options.stateAssetId))
      throw new Error('This emulator profile does not support save synchronization');
    options.signal?.throwIfAborted();
    const battery = selectedSave(
      manifest,
      options.batteryAssetId,
      'battery_save',
      options.compatibleSaves,
    );
    const state = selectedSave(
      manifest,
      options.stateAssetId,
      'save_state',
      options.compatibleSaves,
    );
    if (state && stateCompatibility(state.relativePath, core) === 'incompatible')
      throw new Error('State belongs to a different emulator build');
    async function collect(file: ManifestFile | undefined) {
      if (!file) return undefined;
      const bytes = (
        await client.collect(file.id, { maxBytes: SAVE_LIMIT, signal: options.signal })
      ).bytes;
      bounded(bytes.byteLength, SAVE_LIMIT);
      return { file, bytes };
    }
    const batteryData = await collect(battery);
    if (batteryData && usesDreamcastVmu(core) && batteryData.bytes.byteLength !== dreamcastVmuBytes)
      throw new Error('The selected Dreamcast VMU image must contain 128 KiB');
    return {
      core,
      contentExtension,
      item: item ?? null,
      revision: manifest?.revision ?? null,
      content,
      ...(disk ? { disk } : {}),
      ...(chunks ? { chunks } : {}),
      ...(contentFiles ? { contentFiles } : {}),
      firmware: await collectFirmware(
        client,
        core,
        {
          system,
          libraryId: item?.libraryId ?? selectedSource?.libraryId ?? null,
          files: manifest?.files ?? [],
          source: selectedSource,
          sources,
        },
        options.signal,
      ),
      battery: batteryData,
      state: await collect(state),
    };
  } catch (error) {
    await disk?.release();
    throw error;
  }
}
