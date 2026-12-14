import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { DomainError } from '@ecs/domain';
import { parseManifest } from '@ecs/plugins';
import type { PlayerCoreResource, WebPlayerDescriptor } from '@ecs/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { keepForever } from './content.js';
import type { ServerContext } from './context.js';
import { requireActor } from './http.js';
import { type PlayerAssets, readRegular } from './player-assets.js';
import { MAX_PLAYER_INSTALLED_BYTES, MAX_PLAYER_PROFILES } from './player-limits.js';

const MiB = 1024 * 1024;
export type PlayerFile = 'loader' | 'wasm' | { asset: string };
/**
 * An installed emulator: its description, and a way to read one of its files. The files stay
 * on disk. Each read is checked against the digest recorded when the emulator was loaded, so
 * a file that changed since then is refused instead of served.
 */
export interface PlayerProfileAssets {
  descriptor: WebPlayerDescriptor;
  read(file: PlayerFile): Promise<Buffer>;
}
/** Bytes of an installed emulator, from its description, without touching its files. */
export function playerProfileBytes(descriptor: WebPlayerDescriptor) {
  return (
    descriptor.loader.sizeBytes +
    descriptor.wasm.sizeBytes +
    descriptor.assets.reduce((total, asset) => total + asset.sizeBytes, 0)
  );
}
function filesChanged() {
  return new DomainError(
    'unavailable',
    503,
    "This emulator's files changed or went missing on the server. Try again in a moment. If it keeps happening, remove the emulator and install it again.",
  );
}
/** Digest of a file as large as a core, without holding up other requests while it is computed. */
async function digest(bytes: Buffer) {
  const hash = createHash('sha256');
  for (let offset = 0; offset < bytes.length; offset += 4 * MiB) {
    hash.update(bytes.subarray(offset, offset + 4 * MiB));
    if (offset + 4 * MiB < bytes.length) await new Promise<void>((next) => setImmediate(next));
  }
  return hash.digest('hex');
}
function missingFile() {
  return new DomainError('not-found', 404, 'Browser player asset is not available');
}
const fileKey = (file: PlayerFile) => (typeof file === 'string' ? file : `asset:${file.asset}`);

/** The selected registry itself cannot redirect through a symlink. */
async function directoryWithoutSymlinks(path: string) {
  if (!isAbsolute(path) || !(await lstat(path)).isDirectory()) throw new Error();
}

export async function loadPlayerProfiles(
  directory?: string,
  legacy?: PlayerAssets,
): Promise<{
  items: ReadonlyMap<string, PlayerProfileAssets>;
  defaultProfileId: string | null;
}> {
  const items = new Map<string, PlayerProfileAssets>();
  let totalBytes = 0;
  if (legacy) {
    const d = legacy.descriptor;
    const base = `/play/plugins/${d.id}`;
    items.set(d.id, {
      // The single operator core is a startup snapshot and stays one.
      read: async (file) => {
        if (file === 'loader') return legacy.loader;
        if (file === 'wasm') return legacy.wasm;
        throw missingFile();
      },
      descriptor: {
        profileVersion: 1,
        id: d.id,
        name: d.name,
        systems: d.systems,
        runtime: d.runtime,
        filesystem: d.filesystem,
        threaded: d.threaded,
        saveCompletion: d.saveCompletion,
        contentExtensions: [d.contentExtension],
        maxContentBytes: d.maxContentBytes,
        buildVersion: `${d.frontendCommit}/${d.coreCommit}/${d.emscriptenVersion}`,
        loader: { ...d.loader, url: `${base}/loader.js` },
        wasm: { ...d.wasm, url: `${base}/core.wasm` },
        assets: [],
      },
    });
    totalBytes = legacy.loader.length + legacy.wasm.length;
  }
  if (directory !== undefined) {
    try {
      await directoryWithoutSymlinks(directory);
      const allEntries = await readdir(directory, { withFileTypes: true });
      if (allEntries.some((entry) => entry.isSymbolicLink())) throw new Error();
      const entries = allEntries.filter((entry) => entry.isDirectory());
      if (entries.length + items.size > MAX_PLAYER_PROFILES) throw new Error();
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) throw new Error();
        const root = join(directory, entry.name);
        const manifest = parseManifest(
          JSON.parse((await readRegular(root, 'plugin.json', 64 * 1024)).toString('utf8')),
        );
        const player = manifest.player;
        const web = player?.web;
        if (
          manifest.kind !== 'player' ||
          !player ||
          !web ||
          manifest.entry ||
          items.has(manifest.id)
        )
          throw new Error();
        const base = `/play/plugins/${manifest.id}`;
        const onDisk = new Map<string, { file: string; sha256: string; sizeBytes: number }>();
        // Each file is read once here to check it, then let go; only its digest and size stay.
        const check = async (
          key: PlayerFile,
          spec: { file: string; sha256: string },
          cap: number,
          url: string,
          wasmHeader = false,
        ) => {
          const bytes = await readRegular(
            root,
            spec.file,
            Math.min(cap, MAX_PLAYER_INSTALLED_BYTES - totalBytes),
          );
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          if (sha256 !== spec.sha256) throw new Error();
          if (
            wasmHeader &&
            !bytes.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]))
          )
            throw new Error();
          totalBytes += bytes.length;
          if (totalBytes > MAX_PLAYER_INSTALLED_BYTES) throw new Error();
          onDisk.set(fileKey(key), { file: spec.file, sha256, sizeBytes: bytes.length });
          return { url, sha256, sizeBytes: bytes.length };
        };
        const loader = await check('loader', web.loader, 8 * MiB, `${base}/loader.js`);
        const wasm = await check('wasm', web.wasm, 64 * MiB, `${base}/core.wasm`, true);
        const assetResources = [];
        let assetBytes = 0;
        for (const spec of web.assets) {
          const asset = await check(
            { asset: spec.name },
            spec,
            32 * MiB - assetBytes,
            `${base}/assets/${spec.name}`,
          );
          assetBytes += asset.sizeBytes;
          if (assetBytes > 32 * MiB) throw new Error();
          assetResources.push({ name: spec.name, ...asset });
        }
        items.set(manifest.id, {
          read: async (file) => {
            const expected = onDisk.get(fileKey(file));
            if (!expected) throw missingFile();
            let bytes: Buffer;
            try {
              bytes = await readRegular(root, expected.file, expected.sizeBytes);
            } catch {
              // Never expose filesystem errors or private operator paths.
              throw filesChanged();
            }
            if (bytes.length !== expected.sizeBytes || (await digest(bytes)) !== expected.sha256)
              throw filesChanged();
            return bytes;
          },
          descriptor: {
            profileVersion: 1,
            id: manifest.id,
            name: manifest.name,
            systems: player.systems,
            runtime: web.runtime,
            filesystem: web.filesystem,
            ...(web.systemFilesDirectory ? { systemFilesDirectory: web.systemFilesDirectory } : {}),
            ...(web.defaultInputLayout ? { defaultInputLayout: web.defaultInputLayout } : {}),
            ...(web.defaultCoreOptions ? { defaultCoreOptions: web.defaultCoreOptions } : {}),
            threaded: web.threaded,
            saveCompletion: web.saveCompletion,
            contentExtensions: web.contentExtensions,
            maxContentBytes: web.maxContentBytes,
            buildVersion: web.buildVersion,
            loader,
            wasm,
            assets: assetResources,
          },
        });
      }
    } catch {
      // Never expose filesystem errors, manifest values, or private operator paths.
      throw new Error(
        'Invalid player plugin configuration: unsupported profile or unreadable, unsafe, oversized, or hash-mismatched files',
      );
    }
  }
  const sorted = new Map([...items].sort(([a], [b]) => a.localeCompare(b)));
  return {
    items: sorted,
    defaultProfileId: legacy?.descriptor.id ?? sorted.keys().next().value ?? null,
  };
}

function requireRead(request: FastifyRequest) {
  const actor = requireActor(request);
  if (!(actor.kind === 'user' ? actor.scopes : actor.capabilities).includes('read'))
    throw new DomainError('forbidden', 403, 'Read permission is required');
}
export function registerPlayerProfiles(app: FastifyInstance, context: ServerContext) {
  const profile = (id: string) => {
    const player = context.playerProfiles.get(id);
    if (!player) throw new DomainError('not-found', 404, 'Browser player is not available');
    return player;
  };
  app.get('/api/v1/player/profiles', async (request, reply) => {
    requireRead(request);
    reply.header('cache-control', 'private, no-store');
    return {
      items: [...context.playerProfiles.values()].map((p) => p.descriptor),
      defaultProfileId: context.defaultPlayerProfileId,
    };
  });
  app.get<{ Params: { id: string } }>('/api/v1/player/profiles/:id', async (request, reply) => {
    requireRead(request);
    reply.header('cache-control', 'private, no-store');
    return profile(request.params.id).descriptor;
  });
  const send = (
    request: FastifyRequest,
    reply: import('fastify').FastifyReply,
    bytes: Buffer,
    resource: PlayerCoreResource,
    mime: string,
  ) => {
    reply.header('cache-control', 'private, no-store');
    // An emulator is tens of megabytes and the same on every launch. A request that names the
    // digest it expects may keep it; the player checks the digest again before running it.
    const asked = (request.query as Record<string, unknown> | undefined)?.v;
    if (typeof asked === 'string' && asked.toLowerCase() === resource.sha256.toLowerCase())
      keepForever(reply);
    return reply
      .type(mime)
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-origin')
      .header('etag', `"${resource.sha256}"`)
      .send(bytes);
  };
  for (const [file, key, mime] of [
    ['loader.js', 'loader', 'text/javascript'],
    ['core.wasm', 'wasm', 'application/wasm'],
  ] as const) {
    app.get<{ Params: { id: string } }>(`/play/plugins/:id/${file}`, async (request, reply) => {
      requireRead(request);
      const p = profile(request.params.id);
      reply.header('cache-control', 'private, no-store');
      return send(request, reply, await p.read(key), p.descriptor[key], mime);
    });
  }
  app.get<{ Params: { id: string; name: string } }>(
    '/play/plugins/:id/assets/:name',
    async (request, reply) => {
      requireRead(request);
      const p = profile(request.params.id);
      const resource = p.descriptor.assets.find((a) => a.name === request.params.name);
      if (!resource) throw missingFile();
      reply.header('cache-control', 'private, no-store');
      const bytes = await p.read({ asset: resource.name });
      return send(request, reply, bytes, resource, 'application/octet-stream');
    },
  );
}
