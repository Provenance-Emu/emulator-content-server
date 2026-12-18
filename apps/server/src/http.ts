import { createHash } from 'node:crypto';
import { authorize } from '@ecs/auth';
import type { CatalogDatabase } from '@ecs/database';
import { type Actor, type AssetRecord, DomainError, type ItemRecord } from '@ecs/domain';
import { type ItemPermission, problem } from '@ecs/protocol';
import type { FastifyReply, FastifyRequest } from 'fastify';

type IdempotencyResult = { status: number; body: unknown };
const pendingIdempotency = new WeakMap<
  CatalogDatabase,
  Map<string, { requestHash: string; result: Promise<IdempotencyResult> }>
>();

export function sendProblem(
  reply: FastifyReply,
  error: DomainError,
  request: FastifyRequest,
): FastifyReply {
  return reply
    .status(error.status)
    .type('application/problem+json')
    .send(
      problem({
        code: error.code,
        title: error.message,
        status: error.status,
        detail: error.message,
        instance: request.url,
        requestId: request.id,
        errors: error.details,
      }),
    );
}

export function requireActor(request: FastifyRequest): Actor {
  if (!request.actor) throw new DomainError('unauthorized', 401, 'Authentication is required');
  return request.actor;
}

export function actorKey(actor: Actor): string {
  return actor.kind === 'user' ? `user:${actor.userId}` : `guest:${actor.grantId}`;
}

export function jsonObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DomainError('invalid-body', 400, 'Expected a JSON object');
  }
  return body as Record<string, unknown>;
}

export function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DomainError('invalid-body', 400, `Expected ${key}`);
  }
  return value;
}

export function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new DomainError('invalid-body', 400, `Expected ${key}`);
  return value;
}

export function requiredInteger(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new DomainError('invalid-body', 400, `Expected integer ${key}`);
  }
  return value;
}

export function optionalHex(value: unknown, length: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !new RegExp(`^[a-fA-F0-9]{${length}}$`).test(value)) {
    throw new DomainError('invalid-body', 400, 'Hash has the wrong shape');
  }
  return value.toLowerCase();
}

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new DomainError('invalid-body', 400, 'Expected an array of strings');
  }
  return value;
}

export async function withIdempotency(
  catalog: CatalogDatabase,
  actor: Actor,
  request: FastifyRequest,
  body: unknown,
  exec: () => Promise<{ status: number; body: unknown }>,
): Promise<{ status: number; body: unknown }> {
  const header = request.headers['idempotency-key'];
  if (header === undefined) return exec();
  if (typeof header !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(header)) {
    throw new DomainError('invalid-body', 400, 'Idempotency-Key is invalid');
  }
  const requestHash = createHash('sha256')
    .update(JSON.stringify([request.method, request.url, body]))
    .digest('hex');
  const key = actorKey(actor);
  const existing = catalog.getIdempotency(key, header);
  const pendingKey = JSON.stringify([key, header]);
  let pending = pendingIdempotency.get(catalog);
  const active = pending?.get(pendingKey);
  const recordedHash = existing?.requestHash ?? active?.requestHash;
  if (recordedHash !== undefined && recordedHash !== requestHash) {
    throw new DomainError(
      'idempotency-conflict',
      409,
      'Idempotency key was reused with a different request',
    );
  }
  if (existing) {
    return { status: existing.statusCode, body: JSON.parse(existing.responseJson) as unknown };
  }
  if (active) return active.result;
  if (!pending) {
    pending = new Map();
    pendingIdempotency.set(catalog, pending);
  }
  // Register before execution can yield, including during staging-file creation.
  const result = Promise.resolve().then(async () => {
    const response = await exec();
    catalog.saveIdempotency({
      actorKey: key,
      key: header,
      requestHash,
      statusCode: response.status,
      responseJson: JSON.stringify(response.body),
    });
    return response;
  });
  pending.set(pendingKey, { requestHash, result });
  try {
    return await result;
  } finally {
    pending.delete(pendingKey);
  }
}

/** What an access decision reads: a request may pass a cache of these in place of the catalog. */
export type AccessReader = Pick<CatalogDatabase, 'membership' | 'itemPermissions'>;

/**
 * Memberships and item grants read once per request. A listing decides access for every row;
 * without this each row reads the same membership again. Pass `itemIds` to read their grants
 * in one query up front. The decisions themselves are unchanged.
 */
export function cachedAccess(
  catalog: CatalogDatabase,
  actor: Actor,
  itemIds: readonly string[] = [],
): AccessReader {
  const memberships = new Map<string, ReturnType<CatalogDatabase['membership']>>();
  const grants =
    actor.kind === 'user' && itemIds.length > 0
      ? catalog.itemPermissionsFor(actor.userId, itemIds)
      : new Map<string, ItemPermission[]>();
  const prefetchedFor = actor.kind === 'user' ? actor.userId : null;
  return {
    membership(userId, libraryId) {
      const key = `${userId}\0${libraryId}`;
      if (!memberships.has(key)) memberships.set(key, catalog.membership(userId, libraryId));
      return memberships.get(key) ?? null;
    },
    itemPermissions(userId, itemId) {
      const known = userId === prefetchedFor ? grants.get(itemId) : undefined;
      if (known) return [...known];
      const read = catalog.itemPermissions(userId, itemId);
      if (userId === prefetchedFor) grants.set(itemId, read);
      return [...read];
    },
  };
}

export function libraryDecision(
  catalog: AccessReader,
  actor: Actor,
  libraryId: string,
  action: ItemPermission,
): void {
  const membership = actor.kind === 'user' ? catalog.membership(actor.userId, libraryId) : null;
  const allowed = authorize({
    actor,
    action,
    libraryId,
    itemId: actor.kind === 'guest' ? (actor.itemId ?? undefined) : undefined,
    membership,
  });
  if (!allowed) {
    throw new DomainError(
      membership ? 'forbidden' : 'not-found',
      membership ? 403 : 404,
      'Library is not available',
    );
  }
}

export function itemDecision(
  catalog: AccessReader,
  actor: Actor,
  item: ItemRecord,
  action: ItemPermission,
): void {
  const membership =
    actor.kind === 'user' ? catalog.membership(actor.userId, item.libraryId) : null;
  const itemPermissions =
    actor.kind === 'user' ? catalog.itemPermissions(actor.userId, item.id) : [];
  const allowed = authorize({
    actor,
    action,
    libraryId: item.libraryId,
    itemId: item.id,
    membership,
    itemPermissions,
  });
  if (allowed) return;
  const visible = authorize({
    actor,
    action: 'read',
    libraryId: item.libraryId,
    itemId: item.id,
    membership,
    itemPermissions,
  });
  throw new DomainError(
    visible ? 'forbidden' : 'not-found',
    visible ? 403 : 404,
    'Item is not available',
  );
}

/**
 * Write access to a source the caller can already see (`visibleSource` ran first, so a
 * source the caller cannot read stays a 404). A source outside any library is owner-only.
 */
export function sourceDecision(
  catalog: CatalogDatabase,
  actor: Actor,
  source: { libraryId: string | null },
): void {
  const denied = () => new DomainError('forbidden', 403, 'Write permission is required');
  if (actor.kind !== 'user' || actor.localTrust || !actor.scopes.includes('write')) throw denied();
  if (source.libraryId === null) {
    if (!actor.isOwner || !actor.scopes.includes('admin')) throw denied();
    return;
  }
  const allowed = authorize({
    actor,
    action: 'write',
    libraryId: source.libraryId,
    membership: catalog.membership(actor.userId, source.libraryId),
  });
  if (!allowed) throw denied();
}

export function assetDecision(
  catalog: AccessReader,
  actor: Actor,
  item: ItemRecord,
  asset: AssetRecord,
  action: ItemPermission,
): void {
  const membership =
    actor.kind === 'user' ? catalog.membership(actor.userId, item.libraryId) : null;
  const itemPermissions =
    actor.kind === 'user' ? catalog.itemPermissions(actor.userId, item.id) : [];
  const allowed = authorize({
    actor,
    action,
    libraryId: item.libraryId,
    itemId: item.id,
    assetKind: asset.kind,
    shareable: asset.shareable,
    membership,
    itemPermissions,
  });
  if (allowed) return;
  const visible = authorize({
    actor,
    action: 'read',
    libraryId: item.libraryId,
    itemId: item.id,
    membership,
    itemPermissions,
    shareable: true,
  });
  throw new DomainError(
    visible ? 'forbidden' : 'not-found',
    visible ? 403 : 404,
    'File is not available',
  );
}

export function requireUser(
  request: FastifyRequest,
  scope: ItemPermission,
): Actor & { kind: 'user' } {
  const actor = requireActor(request);
  if (actor.kind !== 'user' || !actor.scopes.includes(scope)) {
    throw new DomainError('forbidden', 403, 'This token cannot perform that action');
  }
  return actor;
}

export function requireOwner(request: FastifyRequest, message: string): Actor & { kind: 'user' } {
  const actor = requireUser(request, 'admin');
  if (!actor.isOwner || actor.localTrust) throw new DomainError('forbidden', 403, message);
  return actor;
}

export function requireRevision(request: FastifyRequest): number {
  const value = request.headers['if-match'];
  const header = typeof value === 'string' ? value : undefined;
  const match = header ? /^"rev-(\d+)"$/.exec(header.trim()) : null;
  if (!match?.[1]) throw new DomainError('precondition-required', 428, 'If-Match must be "rev-N"');
  return Number(match[1]);
}
