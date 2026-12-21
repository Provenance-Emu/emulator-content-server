import { PassThrough } from 'node:stream';
import { hashToken } from '@ecs/auth';
import { DomainError } from '@ecs/domain';
import { parseChangeCursor } from '@ecs/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ServerContext } from './context.js';
import { requireActor } from './http.js';
import { admitLocal } from './local-access.js';

interface Subscriber {
  tick(head: number): void;
  close(): void;
}

/** One cheap high-water query for all idle viewers. Never broadcast another account's rows. */
export function registerChangeStream(
  app: FastifyInstance,
  context: ServerContext,
  query: (request: FastifyRequest, key: string) => string | undefined,
) {
  const { catalog } = context;
  const clients = new Set<Subscriber>();
  let timer: NodeJS.Timeout | undefined;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  app.addHook('preClose', async () => {
    stop();
    for (const client of clients) client.close();
  });
  app.get('/api/v1/changes/stream', { exposeHeadRoute: false }, async (request, reply) => {
    const initial = requireActor(request);
    if (!(initial.kind === 'user' ? initial.scopes : initial.capabilities).includes('read'))
      throw new DomainError('forbidden', 403, 'Read access required');
    const cursor = query(request, 'cursor') ?? 'now';
    const head = catalog.currentChangeCursor();
    let after = cursor === 'now' ? head : parseChangeCursor(cursor);
    if (!Number.isSafeInteger(after) || after < 0)
      throw new DomainError('invalid-body', 400, 'Invalid cursor');
    const exclude = query(request, 'excludeOwnDevice') === '1';
    if (clients.size >= 64)
      throw new DomainError('rate-limited', 429, 'Too many open change streams');
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const digest = bearer ? hashToken(bearer) : undefined;
    const stream = new PassThrough();
    let checkedHead = after;
    let heartbeat = Date.now() + 15000;
    const expires = Date.now() + 5 * 60000;
    const client: Subscriber = {
      close() {
        if (!clients.delete(client)) return;
        stream.end();
        if (!clients.size) stop();
      },
      tick(latest) {
        if (Date.now() >= expires || stream.destroyed || stream.writableNeedDrain)
          return client.close();
        if (latest === checkedHead && Date.now() < heartbeat) return;
        // Recheck token expiry, grants, memberships and local network policy before each batch.
        const actor = digest ? catalog.authenticate(digest) : admitLocal(context, request);
        if (!actor || !(actor.kind === 'user' ? actor.scopes : actor.capabilities).includes('read'))
          return client.close();
        const page = catalog.changes({
          after,
          limit: 100,
          libraryIds: catalog.visibleLibraryIds(actor),
          includeSensitive:
            actor.kind === 'user' || actor.capabilities.includes('share_restricted'),
          itemId: actor.kind === 'guest' ? actor.itemId : null,
          excludeDeviceId: exclude && actor.kind === 'user' ? actor.deviceId : null,
        });
        // A change outside this scope should neither wake the viewer nor advance its cursor.
        checkedHead = page.changes.length === 100 ? page.nextCursor : latest;
        if (!page.changes.length && Date.now() < heartbeat) return;
        after = page.nextCursor;
        heartbeat = Date.now() + 15000;
        stream.write(JSON.stringify({ changes: page.changes, nextCursor: String(after) }) + '\n');
      },
    };
    clients.add(client);
    reply.raw.once('close', client.close);
    stream.once('close', client.close);
    stream.write(JSON.stringify({ changes: [], nextCursor: String(after) }) + '\n');
    if (!timer)
      timer = setInterval(() => {
        try {
          const latest = catalog.currentChangeCursor();
          for (const viewer of clients) {
            try {
              viewer.tick(latest);
            } catch {
              viewer.close();
            }
          }
        } catch {
          for (const viewer of clients) viewer.close();
        }
      }, 400).unref();
    return reply
      .type('application/x-ndjson')
      .header('cache-control', 'private, no-store')
      .header('x-accel-buffering', 'no')
      .send(stream);
  });
}
