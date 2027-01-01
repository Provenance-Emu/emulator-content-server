import { createHash } from 'node:crypto';
import { authorize } from '@ecs/auth';
import type { BrowseRecord, BrowseSelection } from '@ecs/database';
import {
  type Actor,
  type ContentRootRecord,
  DomainError,
  type ItemRecord,
  type SourceFileRecord,
} from '@ecs/domain';
import { decodeBrowseCursor, encodeBrowseCursor } from '@ecs/protocol';
import { probeFile, probeRoot, resolveInside } from '@ecs/storage';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { acceptedEncoding } from './compression.js';
import type { ServerContext } from './context.js';
import { linkedCandidateFiles, linkedCopyCandidates, pickLinkedCopies } from './game-copies.js';
import {
  type AccessReader,
  assetDecision,
  cachedAccess,
  itemDecision,
  jsonObject,
  libraryDecision,
  requireActor,
  requiredString,
  requireOwner,
  requireRevision,
} from './http.js';
import { reserveContentRoots } from './root-mutations.js';

export interface BrowseProbes {
  root: typeof probeRoot;
  file: typeof probeFile;
}

function query(request: FastifyRequest, key: string): string | undefined {
  const value = (request.query as Record<string, unknown>)[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || (value === '' && key !== 'search' && key !== 'systemIds'))
    throw new DomainError('invalid-query', 400, `Invalid ${key}`);
  return value;
}
function scope(request: FastifyRequest, optional = false): string | null | undefined {
  const libraryId = query(request, 'libraryId');
  const unassigned = query(request, 'unassigned');
  if (
    (unassigned !== undefined && unassigned !== 'true') ||
    (libraryId !== undefined && unassigned !== undefined) ||
    (!optional && libraryId === undefined && unassigned === undefined)
  )
    throw new DomainError('invalid-query', 400, 'Choose one library scope');
  return unassigned ? null : libraryId;
}
function actualOwner(actor: Actor): boolean {
  return (
    actor.kind === 'user' && actor.isOwner && !actor.localTrust && actor.scopes.includes('admin')
  );
}
function canWrite(catalog: AccessReader, actor: Actor, item: ItemRecord): boolean {
  try {
    itemDecision(catalog, actor, item, 'write');
    libraryDecision(catalog, actor, item.libraryId, 'write');
    return true;
  } catch (error) {
    if (error instanceof DomainError) return false;
    throw error;
  }
}
function canCreate(catalog: ServerContext['catalog'], actor: Actor, libraryId: string): boolean {
  if (actor.kind === 'guest' && actor.itemId) return false;
  return authorize({
    actor,
    action: 'write',
    libraryId,
    membership: actor.kind === 'user' ? catalog.membership(actor.userId, libraryId) : null,
  });
}
async function bounded<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      for (;;) {
        const item = items[i++];
        if (item === undefined) return;
        await work(item);
      }
    }),
  );
}

export function registerLibraryBrowse(
  app: FastifyInstance,
  context: ServerContext,
  probes: BrowseProbes = { root: probeRoot, file: probeFile },
): void {
  const { catalog } = context;
  app.get('/api/v1/browse-libraries', async (request) => {
    const actor = requireActor(request);
    return {
      items: catalog
        .listBrowseLibraries(actor)
        .map((library) => ({ ...library, canCreateItems: canCreate(catalog, actor, library.id) })),
      nextCursor: null,
    };
  });
  const browse = async (request: FastifyRequest, mode: 'page' | 'find' | 'snapshot') => {
    const find = mode === 'find';
    const snapshot = mode === 'snapshot';
    // Who is asking comes first, so a request without credentials is a 401 whatever it asks.
    const actor = requireActor(request);
    const indexed = query(request, 'indexed') === 'true';
    // Snapshot filters follow the same SQL selection as pages.
    if (
      snapshot &&
      ['cursor', 'limit', 'played'].some(
        (key) => (request.query as Record<string, unknown>)[key] !== undefined,
      )
    )
      throw new DomainError(
        'invalid-query',
        400,
        'Snapshots do not accept pagination or recent play order',
      );
    const libraryId = scope(request) ?? null;
    if (libraryId === null && !actualOwner(actor))
      throw new DomainError(
        'forbidden',
        403,
        'Only the server owner can browse unassigned folders',
      );
    if (
      (actor.kind === 'user' && !actor.scopes.includes('read')) ||
      (actor.kind === 'guest' && !actor.capabilities.includes('read'))
    )
      throw new DomainError('forbidden', 403, 'Read permission is required');
    if (
      libraryId !== null &&
      !catalog.listBrowseLibraries(actor).some((library) => library.id === libraryId)
    )
      throw new DomainError('not-found', 404, 'Library is not available');
    const category = query(request, 'category') ?? (snapshot ? 'games' : undefined);
    if (!category || !['games', 'saves', 'media', 'system_files'].includes(category))
      throw new DomainError('invalid-query', 400, 'Invalid category');
    const sort = query(request, 'sort') ?? 'name_asc';
    if (sort !== 'name_asc' && sort !== 'name_desc')
      throw new DomainError('invalid-query', 400, 'Invalid sort');
    const limit = Number(query(request, 'limit') ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new DomainError('invalid-query', 400, 'limit must be 1-100');
    const rawSearch = query(request, 'search') ?? '';
    if ([...rawSearch].length > 256)
      throw new DomainError('invalid-query', 400, 'Search is too long');
    const search = rawSearch.normalize('NFC').toLowerCase();
    const rootId = query(request, 'rootId');
    const systemId = query(request, 'systemId');
    const includeRomDownload = query(request, 'includeRomDownload');
    if (includeRomDownload !== undefined && !['true', 'false'].includes(includeRomDownload))
      throw new DomainError('invalid-query', 400, 'Invalid includeRomDownload');
    const rawSystems = query(request, 'systemIds');
    const systemIds =
      rawSystems === undefined
        ? undefined
        : [...new Set(rawSystems.split(',').filter(Boolean))].sort();
    if (
      systemIds &&
      ((rawSystems?.length ?? 0) > 12000 ||
        systemIds.length > 100 ||
        systemIds.some(
          (id) =>
            id !== 'unknown' &&
            (id.length > 120 || !/^[A-Za-z0-9]+(?:\.[A-Za-z0-9_-]+)+$/.test(id)),
        ))
    )
      throw new DomainError('invalid-query', 400, 'Invalid system selection');
    if (rootId) {
      const root = catalog.getContentRoot(rootId);
      if (
        !root ||
        root.libraryId !== libraryId ||
        (actor.kind === 'guest' && actor.itemId) ||
        (actor.kind === 'user' &&
          !actor.isOwner &&
          !actor.localTrust &&
          !catalog.membership(actor.userId, libraryId ?? ''))
      )
        throw new DomainError('not-found', 404, 'Folder is not available');
    }
    const played = query(request, 'played');
    if (played !== undefined && (played !== 'recent' || category !== 'games'))
      throw new DomainError('invalid-query', 400, 'played=recent applies to category=games');
    const md5 = find ? query(request, 'md5')?.toLowerCase() : undefined;
    const rawNames = find ? query(request, 'names') : undefined;
    const names = rawNames?.split(',') ?? [];
    if (
      find &&
      (category !== 'games' ||
        systemIds?.length !== 1 ||
        (md5 !== undefined && !/^[a-f0-9]{32}$/.test(md5)) ||
        (rawNames?.length ?? 0) > 2050 ||
        names.length > 2 ||
        names.some((name) => !/^[\p{L}\p{N}]+$/u.test(name)) ||
        (!md5 && names.length === 0))
    )
      throw new DomainError('invalid-query', 400, 'Invalid ROM lookup');
    const lookup = find ? { md5, names } : undefined;
    const selection: BrowseSelection = {
      actor,
      libraryId,
      category: category as BrowseSelection['category'],
      rootId,
      systemId,
      systemIds,
      search,
      lookup,
      sort,
      limit,
      includeRomDownload: includeRomDownload === 'true',
      ...(played ? { played: 'recent' as const } : {}),
      ...(snapshot ? { all: true } : {}),
    };
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          libraryId,
          category,
          rootId: rootId ?? null,
          systemId: systemIds === undefined ? (systemId ?? null) : null,
          systemIds: systemIds ?? null,
          search,
          lookup,
          sort,
          limit,
          actor:
            actor.kind === 'user'
              ? [
                  actor.kind,
                  actor.userId,
                  actor.localTrust ?? false,
                  actor.tokenKind,
                  actor.deviceId,
                ]
              : [actor.kind, actor.grantId],
        }),
      )
      .digest('hex');
    const cursor = query(request, 'cursor');
    if (cursor && played)
      throw new DomainError('invalid-query', 400, 'played=recent is one page without a cursor');
    if (cursor) {
      selection.position = decodeBrowseCursor(cursor, fingerprint);
      if (!selection.position)
        throw new DomainError('invalid-cursor', 400, 'This page has changed. Refresh the library.');
    }
    const page = await catalog.readBrowse(selection);
    const sourceRows = page.items.filter(
      (row): row is Extract<BrowseRecord, { entityType: 'source' }> => row.entityType === 'source',
    );
    // A game with no ROM file of its own offers a linked local copy instead, as its copies list
    // it, read for every such game at once rather than game by game. Its candidates are read
    // first, so the folders they live in are checked below with the listed files' folders.
    const linkedCandidates = linkedCopyCandidates(
      context,
      actor,
      page.items.flatMap((row) =>
        row.entityType === 'item' &&
        row.romDownload &&
        row.romDownload.romFileCount === 0 &&
        !row.romDownload.requiresSystemFiles
          ? [row.item]
          : [],
      ),
    );
    const linkedFiles = linkedCandidateFiles(linkedCandidates);
    // Each folder once, however many of its files are listed or linked.
    const roots = new Map(
      [
        ...new Set([
          ...sourceRows.map((row) => row.source.rootId),
          ...linkedFiles.map((source) => source.rootId),
        ]),
      ].map((id) => [id, catalog.getContentRoot(id)]),
    );
    const indexedOnline = new Set<string>();
    const rootChecks = new Map<string, Awaited<ReturnType<typeof probeRoot>>>();
    const rootMedia = new Map<string, string | null>();
    await bounded([...roots.entries()], async ([id, root]) => {
      if (!root) return;
      if (indexed) {
        const saved = catalog.indexedRoot(id);
        if (saved?.availability !== 'offline') indexedOnline.add(id);
        rootMedia.set(id, saved?.medium ?? null);
        return;
      }
      let pinned = true;
      try {
        await resolveInside(root.path, '.ecs-browse-check', { pinnedRoot: true });
      } catch {
        pinned = false;
      }
      if (pinned) {
        const live = await probes.root(root.path);
        rootChecks.set(id, live);
        rootMedia.set(id, live.medium);
        catalog.recordRootCheck({
          rootId: id,
          availability: live.online ? 'online' : 'offline',
          medium: live.medium,
        });
      } else {
        const medium = catalog.contentRootMedium(id);
        rootMedia.set(id, medium);
        catalog.recordRootCheck({ rootId: id, availability: 'offline', medium });
      }
    });
    // A file in a folder that just answered, checked on disk and its record kept up to date.
    const probeSource = async (
      source: SourceFileRecord,
      root: ContentRootRecord,
      check: Awaited<ReturnType<typeof probeRoot>>,
    ): Promise<Pick<SourceFileRecord, 'availability' | 'size' | 'blocks'>> => {
      let full: string;
      try {
        full = await resolveInside(root.path, source.relativePath, { pinnedRoot: true });
      } catch {
        const gone = {
          availability: 'offline' as const,
          size: source.size,
          blocks: source.blocks,
        };
        catalog.updateSourcePresence(source.id, gone);
        return gone;
      }
      const live = await probes.file(full, check.medium, true);
      catalog.updateSourcePresence(source.id, live);
      return live;
    };
    // What each file checked here was found to be, for the linked copies below.
    const checked = new Map<string, Pick<SourceFileRecord, 'availability' | 'size'>>();
    const sources = new Map<string, unknown>();
    await bounded(sourceRows, async ({ source }) => {
      const root = roots.get(source.rootId);
      const check = rootChecks.get(source.rootId);
      let availability = source.availability;
      let size = source.size;
      if (indexed) {
        if (!indexedOnline.has(source.rootId)) availability = 'offline';
      } else if (!check?.online) {
        availability = 'offline';
        // A page keeps what it found for each file it lists. A snapshot is a read that can hold
        // tens of thousands of files, so it writes nothing per file: the folder's check above is
        // kept, and its files keep what their last scan found until the folder answers again.
        if (!snapshot)
          catalog.updateSourcePresence(source.id, { availability, size, blocks: source.blocks });
      } else if (root && (!snapshot || source.availability === 'offline')) {
        // A page checks each of its files. Inside a folder that answered just now, a snapshot
        // keeps what the last scan found, and checks only the files last seen offline (by a page,
        // a download or a scan), which would otherwise stay listed offline once they are back.
        ({ availability, size } = await probeSource(source, root, check));
        checked.set(source.id, { availability, size });
      }
      sources.set(source.id, {
        id: source.id,
        rootId: source.rootId,
        libraryId: source.libraryId,
        name: source.displayName,
        ...(source.title ? { title: source.title } : {}),
        ...(source.artworkAvailable
          ? {
              artworkAvailable: true,
              artworkPath: `/api/v1/sources/${source.id}/matches/selections/artwork/content`,
              ...(source.artworkVersion ? { artworkVersion: source.artworkVersion } : {}),
            }
          : {}),
        ...(source.details ? { details: source.details } : {}),
        kind: source.kind,
        size,
        systemId: source.systemId,
        groupFileCount: source.groupMembers?.length ?? 0,
        groupError: source.groupError ?? null,
        availability,
        medium: rootMedia.get(source.rootId) ?? 'unknown',
        contentPath: `/api/v1/sources/${source.id}/content`,
      });
    });
    // Every row's access is decided as before, reading each membership and item grant once.
    const access = cachedAccess(catalog, actor, [
      ...new Set(page.items.flatMap((row) => (row.entityType === 'source' ? [] : [row.item.id]))),
    ]);
    // Inside a folder that answered just now, a linked file keeps what its last scan found, as a
    // snapshot's listed files do, unless it was last seen offline: that one is checked, so a
    // folder's copies come back with it. In a folder that did not answer, every copy is offline.
    await bounded(
      linkedFiles.filter(
        (source) =>
          source.availability === 'offline' &&
          !checked.has(source.id) &&
          rootChecks.get(source.rootId)?.online,
      ),
      async (source) => {
        const root = roots.get(source.rootId);
        const check = rootChecks.get(source.rootId);
        if (root && check) checked.set(source.id, await probeSource(source, root, check));
      },
    );
    const linkedCopies = pickLinkedCopies(linkedCandidates, (source) =>
      indexedOnline.has(source.rootId) || rootChecks.get(source.rootId)?.online
        ? (checked.get(source.id) ?? { availability: source.availability, size: source.size })
        : { availability: 'offline', size: source.size },
    );
    return {
      items: page.items.map((row) => {
        if (row.entityType === 'item') {
          itemDecision(access, actor, row.item, 'read');
          if (row.previewAsset) assetDecision(access, actor, row.item, row.previewAsset, 'read');
          const summary = row.romDownload;
          const linked = summary ? linkedCopies.get(row.item.id) : undefined;
          return {
            entityType: 'item',
            id: row.item.id,
            name: row.item.title,
            libraryId: row.item.libraryId,
            systemId: row.item.systemIdentifier,
            item: row.item,
            ...(row.previewAsset ? { previewAsset: row.previewAsset } : {}),
            ...(summary
              ? {
                  romDownload: {
                    ...summary,
                    ...(linked
                      ? {
                          linkedSource: {
                            filename: linked.name,
                            grouped: linked.grouped,
                            ...(linked.grouped ? {} : { sizeBytes: linked.sizeBytes }),
                          },
                        }
                      : {}),
                  },
                }
              : {}),
            canUpload: canWrite(access, actor, row.item),
            canAdopt: false,
            ...playFacts(row),
          };
        }
        if (row.entityType === 'asset') {
          assetDecision(access, actor, row.item, row.asset, 'read');
          let canAdopt = false;
          if (row.asset.conflictOf) {
            try {
              assetDecision(access, actor, row.item, row.asset, 'write');
              canAdopt = true;
            } catch (error) {
              if (!(error instanceof DomainError)) throw error;
            }
          }
          return {
            entityType: 'asset',
            id: row.asset.id,
            name: row.asset.displayName,
            libraryId: row.item.libraryId,
            systemId: row.item.systemIdentifier,
            asset: row.asset,
            parentItem: row.item,
            canUpload: canWrite(access, actor, row.item),
            canAdopt,
          };
        }
        return {
          entityType: 'source',
          id: row.source.id,
          name: row.source.title ?? row.source.displayName,
          libraryId: row.source.libraryId,
          systemId: row.source.systemId,
          source: sources.get(row.source.id),
          canUpload: false,
          canAdopt: false,
          ...playFacts(row),
        };
      }),
      systemCounts: page.systemCounts,
      nextCursor: page.next ? encodeBrowseCursor(fingerprint, page.next) : null,
    };
  };
  // Only indexed results are independent of the filesystem. Bound both memory and
  // the number of filters. Re-authenticate every request before matching a private entry.
  const cache = new Map<string, { body: string; etag: string }>();
  // Validators for oversized listings cannot evict reusable page bodies.
  const validators = new Map<string, string>();
  // A large library can exceed the body budget yet fit comfortably on the wire.
  // Keep only one compressed snapshot, separate from the small page cache.
  let snapshot: { key: string; encoding: string; body: Buffer; etag: string } | undefined;
  const pending = new WeakMap<FastifyRequest, { key: string; stamp: string; etag: string }>();
  const setHeaders = (reply: FastifyReply, etag: string) => {
    reply
      .header('etag', etag)
      .header('cache-control', 'private, no-cache')
      .header('vary', 'accept-encoding, authorization');
  };
  let stamp = '',
    bytes = 0;
  const serve = async (request: FastifyRequest, reply: FastifyReply, mode: 'page' | 'snapshot') => {
    const actor = requireActor(request);
    const flag = query(request, 'indexed');
    if (flag !== undefined && !['true', 'false'].includes(flag))
      throw new DomainError('invalid-query', 400, 'Invalid indexed option');
    const indexed = flag === 'true';
    if (!indexed && mode === 'page') return browse(request, mode);
    const before = indexed ? catalog.browseStamp() : '';
    if (indexed && stamp !== before) {
      cache.clear();
      validators.clear();
      snapshot = undefined;
      bytes = 0;
      stamp = before;
    }
    const key = indexed
      ? createHash('sha256')
          .update(JSON.stringify([actor, mode, request.query]))
          .digest('hex')
      : '';
    const validator = indexed ? validators.get(key) : undefined;
    if (validator && notModified(request.headers['if-none-match'], validator)) {
      setHeaders(reply, validator);
      return reply.code(304).send();
    }
    if (
      indexed &&
      mode === 'snapshot' &&
      snapshot?.key === key &&
      snapshot.etag === validator &&
      snapshot.encoding === acceptedEncoding(request.headers['accept-encoding']?.toString())
    ) {
      setHeaders(reply, snapshot.etag);
      return reply
        .type('application/json; charset=utf-8')
        .header('content-encoding', snapshot.encoding)
        .send(snapshot.body);
    }
    let answer = indexed ? cache.get(key) : undefined;
    if (!answer) {
      const page = await browse(request, mode);
      const { items, systemCounts } = page;
      const body = JSON.stringify(
        mode === 'page'
          ? page
          : {
              libraryId: scope(request) ?? null,
              category: query(request, 'category') ?? 'games',
              itemCount: items.length,
              systemCounts,
              items,
            },
      );

      const version = createHash('sha256').update(body).digest('hex').slice(0, 32);
      answer = {
        body: mode === 'page' ? body : `{"version":"${version}",${body.slice(1)}`,
        etag: `W/"${version}"`,
      };
      const cost = answer.body.length * 2;
      const budget = 24 * 1024 * 1024;
      if (indexed && stamp === before && catalog.browseStamp() === before && !cache.has(key)) {
        if (cost > budget) {
          if (!validators.has(key) && validators.size >= 128) {
            const oldest = validators.keys().next().value;
            if (oldest !== undefined) validators.delete(oldest);
          }
          validators.set(key, answer.etag);
          if (mode === 'snapshot') pending.set(request, { key, stamp: before, etag: answer.etag });
        } else {
          while (bytes + cost > budget || cache.size >= 128) {
            const oldest = cache.keys().next().value;
            if (oldest === undefined) break;
            bytes -= (cache.get(oldest)?.body.length ?? 0) * 2;
            cache.delete(oldest);
          }
          cache.set(key, answer);
          bytes += cost;
        }
      }
    }
    setHeaders(reply, answer.etag);
    if (notModified(request.headers['if-none-match'], answer.etag)) return reply.code(304).send();
    return reply.type('application/json; charset=utf-8').send(answer.body);
  };
  app.get('/api/v1/browse', (request, reply) => serve(request, reply, 'page'));
  app.get('/api/v1/browse/find', (request) => browse(request, 'find'));
  app.get(
    '/api/v1/browse/snapshot',
    {
      // Route hooks run after the shared JSON compressor. Reuse its output without
      // compressing twice or retaining the uncompressed listing across requests.
      onSend: async (request, reply, payload) => {
        const entry = pending.get(request);
        if (
          !entry ||
          reply.statusCode !== 200 ||
          !Buffer.isBuffer(payload) ||
          payload.length > 8 * 1024 * 1024
        )
          return payload;
        const encoding = reply.getHeader('content-encoding');
        if (
          (encoding === 'br' || encoding === 'gzip') &&
          reply.getHeader('etag') === entry.etag &&
          entry.stamp === stamp &&
          validators.get(entry.key) === entry.etag &&
          catalog.browseStamp() === stamp
        ) {
          snapshot = { key: entry.key, encoding, body: payload, etag: entry.etag };
        }
        return payload;
      },
    },
    (request, reply) => serve(request, reply, 'snapshot'),
  );
  app.post('/api/v1/plays', async (request, reply) => {
    const actor = requireActor(request);
    if (actor.kind !== 'user')
      throw new DomainError('forbidden', 403, 'A guest link keeps no play history');
    if (!actor.scopes.includes('read'))
      throw new DomainError('forbidden', 403, 'Read permission is required');
    const body = jsonObject(request.body);
    const sourceId = body.sourceId;
    const itemId = body.itemId;
    const id = sourceId ?? itemId;
    if (
      (sourceId === undefined) === (itemId === undefined) ||
      typeof id !== 'string' ||
      !id ||
      id.length > 200
    )
      throw new DomainError('invalid-body', 400, 'Send exactly one of sourceId or itemId');
    // One answer whether the game is missing or not this account's to see.
    if (!catalog.recordPlay(actor, { entityType: sourceId === undefined ? 'item' : 'source', id }))
      throw new DomainError('not-found', 404, 'Game is not available');
    return reply.code(204).send();
  });
  app.get('/api/v1/root-summaries', async (request) => {
    const actor = requireOwner(request, 'Only the server owner can read folder summaries');
    const libraryId = scope(request, true);
    if (libraryId && !catalog.getLibrary(libraryId))
      throw new DomainError('not-found', 404, 'Library not found');
    return {
      items: catalog.listContentRootSummaries({ actor, libraryId }).map((row) => ({
        root: {
          id: row.id,
          path: row.path,
          label: row.label,
          libraryId: row.libraryId,
          createdAt: row.createdAt,
        },
        indexedFileCount: row.indexedFileCount,
        scanState: row.scanState,
        lastScanAt: row.lastScanCompletedAt,
        lastCheckAt: row.lastCheckedAt,
        online: row.availability === 'unknown' ? null : row.availability === 'online',
        medium: row.medium,
      })),
    };
  });
  app.patch('/api/v1/libraries/:libraryId', async (request, reply) => {
    const actor = requireOwner(request, 'Only the server owner can rename libraries');
    const name = requiredString(jsonObject(request.body), 'name').trim();
    if (name.length > 80) throw new DomainError('invalid-body', 400, 'Library name is too long');
    const library = catalog.renameLibrary({
      id: (request.params as { libraryId: string }).libraryId,
      name,
      baseRevision: requireRevision(request),
      actorId: actor.userId,
      deviceId: actor.deviceId,
    });
    return reply.header('etag', `"rev-${library.revision}"`).send(library);
  });
  app.put('/api/v1/roots/:rootId/library', async (request) => {
    const actor = requireOwner(request, 'Only the server owner can assign folders');
    const rootId = (request.params as { rootId: string }).rootId;
    const releaseRoots = reserveContentRoots(catalog, [rootId]);
    try {
      return catalog.assignUnassignedRoot({
        rootId,
        libraryId: requiredString(jsonObject(request.body), 'libraryId'),
        actorId: actor.userId,
        deviceId: actor.deviceId,
      });
    } finally {
      releaseRoots();
    }
  });
}

/** If-None-Match names this ETag, or any. Tags compare weakly, by their value, as RFC 9110 asks. */
export function notModified(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, '');
  return (Array.isArray(header) ? header.join(',') : header)
    .split(',')
    .map(opaque)
    .some((tag) => tag === '*' || tag === opaque(etag));
}

/** What is known of this account's time with a game: when it last played, and counts an app kept. */
function playFacts(row: {
  isFavorite?: boolean;
  rating?: number;
  playedAt?: string;
  playCount?: number;
  secondsPlayed?: number;
}) {
  return {
    ...(row.isFavorite !== undefined ? { isFavorite: row.isFavorite } : {}),
    ...(row.rating !== undefined ? { rating: row.rating } : {}),
    ...(row.playedAt ? { lastPlayedAt: row.playedAt } : {}),
    ...(row.playCount !== undefined ? { playCount: row.playCount } : {}),
    ...(row.secondsPlayed !== undefined ? { secondsPlayed: row.secondsPlayed } : {}),
  };
}
