import { type FileHandle, open, stat } from 'node:fs/promises';
import { relative } from 'node:path';
import { pipeline, Transform } from 'node:stream';
import type { CatalogDatabase } from '@ecs/database';
import { type Actor, DomainError } from '@ecs/domain';
import {
  etagMatches,
  ifRangeMatches,
  isRestrictedAssetKind,
  parseSingleRange,
  strongEtag,
  validateAssetKind,
} from '@ecs/protocol';
import {
  blobPath,
  FileContentReader,
  locationOnline,
  probeFile,
  probeRoot,
  resolveInside,
} from '@ecs/storage';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerContext } from './context.js';
import { assetDecision, requireActor } from './http.js';
import { downloadEtag, sourceMetadata } from './source-metadata.js';
export async function blobRoot(context: ServerContext, sha256: string): Promise<string> {
  const record = context.catalog.blobRecord(sha256);
  if (!record?.locationId) return context.dataDir;
  const location = context.catalog.getStorageLocation(record.locationId);
  if (location) {
    try {
      await resolveInside(location.path, 'blobs', { pinnedRoot: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new DomainError('not-found', 404, 'Stored bytes are unavailable');
    }
  }
  if (!location || !(await locationOnline(location.path))) {
    throw new DomainError(
      'location-offline',
      503,
      `Storage location ${location?.label ?? 'unknown'} is offline`,
    );
  }
  return location.path;
}

export async function storedBlob(
  context: ServerContext,
  sha256: string,
): Promise<{ path: string; size: number }> {
  const root = await blobRoot(context, sha256);
  try {
    let path: string;
    try {
      path = await resolveInside(root, relative(root, blobPath(root, sha256)), {
        pinnedRoot: true,
      });
    } catch {
      throw new DomainError('not-found', 404, 'Stored bytes are unavailable');
    }
    return { path, size: (await stat(path)).size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new DomainError('not-found', 404, 'Stored bytes are missing');
    }
    throw error;
  }
}

export function canSeeRoot(
  actor: Actor,
  libraryId: string | null,
  catalog: CatalogDatabase,
): boolean {
  if (actor.kind === 'guest')
    return actor.capabilities.includes('read') && !actor.itemId && libraryId === actor.libraryId;
  if (actor.isOwner || actor.localTrust === true) return true;
  if (libraryId === null) return false;
  return catalog.visibleLibraryIds(actor).includes(libraryId);
}

export function canSeeSource(actor: Actor, libraryId: string | null, kind: string): boolean {
  if (actor.kind !== 'guest') return true;
  if (!actor.capabilities.includes('read') || actor.itemId || libraryId !== actor.libraryId)
    return false;
  const parsed = validateAssetKind(kind);
  return !(
    parsed &&
    isRestrictedAssetKind(parsed) &&
    !actor.capabilities.includes('share_restricted')
  );
}

export async function sendSourceContent(
  context: ServerContext,
  request: FastifyRequest,
  reply: FastifyReply,
  resourceId: string,
): Promise<FastifyReply> {
  const actor = requireActor(request);
  if (actor.kind === 'user' && !actor.scopes.includes('read')) {
    throw new DomainError('forbidden', 403, 'This token cannot read');
  }
  const sourceId = resourceId;
  const source = context.catalog.getSource(sourceId);
  if (!source || !canSeeSource(actor, source.libraryId, source.kind)) {
    throw new DomainError('not-found', 404, 'Source file not found');
  }
  if (!canSeeRoot(actor, source.libraryId, context.catalog)) {
    throw new DomainError('not-found', 404, 'Source file not found');
  }
  const root = context.catalog.getContentRoot(source.rootId);
  if (!root) throw new DomainError('not-found', 404, 'Source file not found');
  let full: string;
  try {
    full = await resolveInside(root.path, source.relativePath, { pinnedRoot: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      context.catalog.markRootOffline(root.id);
      throw new DomainError('source-offline', 503, 'That disk is not connected');
    }
    throw new DomainError('not-found', 404, 'Source file not found');
  }
  const probe = await probeRoot(root.path);
  if (!probe.online) {
    context.catalog.markRootOffline(root.id);
    throw new DomainError('source-offline', 503, 'That disk is not connected');
  }
  const live = await probeFile(full, probe.medium, true);
  context.catalog.updateSourcePresence(source.id, live);
  if (live.availability === 'evicted') {
    throw new DomainError('source-evicted', 409, 'That file is only a placeholder on this machine');
  }
  if (live.availability === 'offline') {
    throw new DomainError('source-offline', 503, 'That disk is not connected');
  }
  // The strong tag is what lets a dropped download continue: If-Range never matches a weak one.
  // Answers without a body need only the file's metadata, so they never open it.
  const { downloadEtag: etag, size } = await sourceMetadata(full, source.id);
  reply.header('accept-ranges', 'bytes');
  reply.header('etag', etag);
  if (etagMatches(headerString(request, 'if-none-match'), etag)) {
    return reply.status(304).send();
  }
  if (request.method === 'HEAD')
    return sendRange(request, reply, { path: full, offset: 0, size, etag });
  // The body, its size and the tag If-Range is checked against all come from one open file, so a
  // file replaced at this path meanwhile can never be spliced into a resumed download.
  let handle: FileHandle;
  try {
    handle = await open(full, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new DomainError('not-found', 404, 'Source file not found');
    throw error;
  }
  let opened: { size: number; etag: string; handle: OpenedFile };
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) throw new DomainError('not-found', 404, 'Source file not found');
    opened = {
      size: Number(info.size),
      etag: downloadEtag(source.id, info.size, info.mtimeNs),
      handle: { file: handle, size: info.size, mtimeNs: info.mtimeNs },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
  reply.header('etag', opened.etag);
  return sendRange(request, reply, { path: full, offset: 0, ...opened });
}

/** An open file, with the size and modification time that its tag was built from. */
export interface OpenedFile {
  file: FileHandle;
  size: bigint;
  mtimeNs: bigint;
}

/**
 * Decides whether a client may keep these bytes. A request that names the digest it expects
 * (`v`) and is right is asking for bytes that can never change. Call this only after access is
 * decided. It marks the answer as checked every time; `keepForever` lifts that once the answer
 * is known to be the bytes themselves, so a refusal or an unusable range is never kept.
 */
export function wantsKeptContent(
  request: FastifyRequest,
  reply: FastifyReply,
  sha256: string,
): boolean {
  reply.header('cache-control', 'private, no-cache');
  const asked = (request.query as Record<string, unknown> | undefined)?.v;
  return typeof asked === 'string' && asked.toLowerCase() === sha256.toLowerCase();
}

/**
 * Lets the client keep the answer for a year. It varies by `Authorization`: another account on
 * the same browser never receives bytes from the cache that it was not served itself.
 */
export function keepForever(reply: FastifyReply): void {
  reply.header('cache-control', 'private, max-age=31536000, immutable');
  const vary = String(reply.getHeader('vary') ?? '');
  if (!/\bauthorization\b/i.test(vary))
    reply.header('vary', vary ? `${vary}, authorization` : 'authorization');
}

export async function sendContent(
  context: ServerContext,
  request: FastifyRequest,
  reply: FastifyReply,
  resourceId: string,
): Promise<FastifyReply> {
  const actor = requireActor(request);
  const asset = context.catalog.getAsset(resourceId);
  const item = asset ? context.catalog.getItem(asset.itemId) : null;
  if (!asset || !item) throw new DomainError('not-found', 404, 'File not found');
  assetDecision(context.catalog, actor, item, asset, 'read');
  const stored = await storedBlob(context, asset.sha256);
  const etag = strongEtag(asset.sha256);
  reply.header('accept-ranges', 'bytes');
  reply.header('etag', etag);
  // Pictures are what a library reads again on every visit. Games, saves and system files are
  // fetched on purpose and always checked with the server.
  const keep = wantsKeptContent(request, reply, asset.sha256) && asset.kind === 'artwork';
  if (etagMatches(headerString(request, 'if-none-match'), etag)) {
    if (keep) keepForever(reply);
    return reply.status(304).send();
  }
  return sendRange(request, reply, {
    path: stored.path,
    offset: 0,
    size: stored.size,
    etag,
    keep,
  });
}

/**
 * Sends the bytes, or the asked-for range of them. With `handle`, the bytes come from that open
 * file rather than `path`, and this closes it on every outcome: once the body ends, fails or the
 * client goes away. A file edited in place while it is sent breaks the transfer instead of
 * finishing it, so a resumed download never joins old bytes to new ones.
 */
export async function sendRange(
  request: FastifyRequest,
  reply: FastifyReply,
  source: {
    path: string;
    offset: number;
    size: number;
    etag: string;
    keep?: boolean;
    handle?: OpenedFile;
  },
): Promise<FastifyReply> {
  const { handle } = source;
  let streaming = false;
  try {
    const body = rangeBody(request, reply, source);
    if (!body) return reply;
    if (!handle) {
      const reader = new FileContentReader(source.path, source.offset + source.size);
      return reply.send(reader.openRange(source.offset + body.start, source.offset + body.end));
    }
    const stream = unchangedBody(
      reply,
      handle,
      source.offset + body.start,
      source.offset + body.end,
    );
    streaming = true;
    return reply.send(stream);
  } finally {
    if (handle && !streaming) await handle.file.close();
  }
}

/**
 * Reads the range from the open file and checks, after each chunk is read and before it is sent,
 * that the file still has the size and modification time its tag was built from. A chunk is a
 * mebibyte, so the check is one fstat per mebibyte read, which costs far less than the read; and
 * because every chunk is checked after it was read, no byte written after the tag was made is ever
 * sent. A change breaks the transfer, so the client asks again and gets the new tag.
 */
function unchangedBody(
  reply: FastifyReply,
  opened: OpenedFile,
  start: number,
  end: number,
): Transform {
  const { file, size, mtimeNs } = opened;
  // At the end of the range this closes the file itself, once nothing more will be read or
  // checked: the read stream closing it at its end could race a check still waiting on the last
  // chunk. When the transfer ends early (a changed file, or Fastify destroying the body because
  // the client went away), pipeline destroys the read stream, and a file stream's destroy closes
  // its handle whatever autoClose says; the close below then has nothing left to do. Keep this a
  // pipeline: a plain pipe would not pass the body's destroy back and the file would stay open.
  const read = file.createReadStream({ start, end, highWaterMark: 1024 * 1024, autoClose: false });
  // A failure before the first byte becomes an error answer, which must not carry the file's tag
  // or range. Fastify replaces the length and type itself.
  const failed = (error: Error) => {
    if (!reply.raw.headersSent) reply.removeHeader('etag').removeHeader('content-range');
    return error;
  };
  read.on('error', failed);
  const checked = new Transform({
    transform(chunk, _encoding, callback) {
      file.stat({ bigint: true }).then(
        (now) => {
          if (now.size === size && now.mtimeNs === mtimeNs) return callback(null, chunk);
          callback(failed(new Error('The file changed while it was being sent')));
        },
        (error: Error) => callback(failed(error)),
      );
    },
  });
  pipeline(read, checked, () => {
    file.close().catch(() => {});
  });
  return checked;
}

/** Sets the status and headers. Returns the byte range to send, or nothing when the answer is sent. */
function rangeBody(
  request: FastifyRequest,
  reply: FastifyReply,
  source: { size: number; etag: string; keep?: boolean },
): { start: number; end: number } | undefined {
  const { size } = source;
  const rangeHeader = headerString(request, 'range');
  let status = 200;
  let start = 0;
  let end = Math.max(size - 1, 0);
  if (rangeHeader && ifRangeMatches(headerString(request, 'if-range'), source.etag)) {
    const parsed = parseSingleRange(rangeHeader, size);
    if (parsed.type === 'invalid') {
      throw new DomainError('invalid-range', 400, 'Only one byte range is supported');
    }
    if (parsed.type === 'unsatisfiable') {
      reply.status(416).header('content-range', `bytes */${size}`).send();
      return undefined;
    }
    status = 206;
    start = parsed.start;
    end = parsed.end;
    reply.header('content-range', `bytes ${start}-${end}/${size}`);
  }
  if (source.keep) keepForever(reply);
  const length = size === 0 ? 0 : end - start + 1;
  reply.header('content-type', 'application/octet-stream');
  reply.header('content-length', String(length));
  reply.status(status);
  if (request.method === 'HEAD' || length === 0) {
    reply.send();
    return undefined;
  }
  return { start, end };
}

function headerString(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}
