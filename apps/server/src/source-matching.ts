import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PROVIDERS_FAILED_REASON } from '@ecs/database';
import { type Actor, DomainError } from '@ecs/domain';
import { normalizeCheats } from '@ecs/plugins/cheats';
import {
  automaticFillRank,
  isBuiltinArtworkUrl,
  type MatchCandidate,
  type MatchCompanion,
  type MatchingInput,
  patchFingerprint,
  reconcileCandidates,
} from '@ecs/plugins/matching';
import {
  closeMatchingWorkers,
  type MatchingPluginDescription,
  matchingJob,
} from '@ecs/plugins/matching-host';
import { validateSystemIdentifier } from '@ecs/protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ServerContext } from './context.js';
import { verifyHostedResource } from './hosted-resources.js';
import { requireOwner } from './http.js';
import { boundedFile, imageType } from './matching-files.js';
import { identifySource } from './rom-identification.js';
import { localSource, visibleSource } from './source-groups.js';
import { sourceMetadata } from './source-metadata.js';
import { runAutomaticOrganization } from './source-organization.js';
import { matchSlot, registerSourceSelections } from './source-selections.js';

export function matchBody(value: unknown): {
  online: boolean;
  checksum: boolean;
  autoSave?: boolean;
  allowExactNames?: boolean;
  refreshCatalogs?: boolean;
  providerIds?: string[];
  managerId?: string;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new DomainError('invalid-request', 400, 'Expected matching options');
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some(
      (key) =>
        ![
          'online',
          'autoSave',
          'checksum',
          'allowExactNames',
          'refreshCatalogs',
          'providerIds',
          'managerId',
        ].includes(key),
    ) ||
    ['online', 'checksum', 'allowExactNames', 'refreshCatalogs', 'autoSave'].some(
      (key) => record[key] !== undefined && typeof record[key] !== 'boolean',
    )
  )
    throw new DomainError('invalid-request', 400, 'Invalid matching options');
  const identifier = (id: unknown): id is string =>
    typeof id === 'string' && id.length <= 120 && /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/.test(id);
  if (
    record.providerIds !== undefined &&
    (!Array.isArray(record.providerIds) ||
      record.providerIds.length > 32 ||
      record.providerIds.some((id) => !identifier(id)) ||
      new Set(record.providerIds).size !== record.providerIds.length)
  )
    throw new DomainError('invalid-request', 400, 'Invalid providers');
  if (record.managerId !== undefined && !identifier(record.managerId))
    throw new DomainError('invalid-request', 400, 'Invalid manager');
  return {
    online: record.online === true,
    checksum: record.checksum === true,
    ...(record.autoSave === true ? { autoSave: true } : {}),
    ...(record.refreshCatalogs === true ? { refreshCatalogs: true } : {}),
    ...(record.allowExactNames === true ? { allowExactNames: true } : {}),
    ...(record.providerIds ? { providerIds: record.providerIds as string[] } : {}),
    ...(record.managerId ? { managerId: record.managerId as string } : {}),
  };
}

type InspectionOptions = ReturnType<typeof matchBody> & { bundledLocalOnly?: boolean };

export interface SourceMatchingService {
  inspect(
    actor: Actor & { kind: 'user' },
    sourceId: string,
    options: InspectionOptions,
    signal: AbortSignal,
  ): Promise<MatchingInspection>;
  validateInspection(actor: Actor, stamps: Record<string, string>): Promise<void>;
  readResource(
    actor: Actor,
    sourceId: string,
    candidate: MatchCandidate & { providerId: string },
    signal: AbortSignal,
  ): Promise<{
    bytes: Buffer;
    contentType: string;
    fileName: string;
    originKind: import('@ecs/domain').AssetKind | null;
  }>;
  prepareCatalogs?(systemIds: string[], signal: AbortSignal): Promise<void>;
  autoMatch(
    actor: Actor & { kind: 'user' },
    sourceId: string,
    options: ReturnType<typeof matchBody>,
    signal: AbortSignal,
  ): Promise<{
    status: 'saved' | 'review' | 'unmatched' | 'skipped';
    saved: number;
    suggestions: number;
    error: string | null;
  }>;
}
export interface MatchingInspection {
  sourceId: string;
  input: MatchingInput;
  stamps: Record<string, string>;
  candidates: (MatchCandidate & { providerId: string })[];
  problems: { providerId: string; code: string }[];
}
export function registerSourceMatching(
  app: FastifyInstance,
  context: ServerContext,
  onIdentityChanged?: (rootId: string, sourceId: string) => void,
): SourceMatchingService {
  type Job = {
    sourceId: string;
    ownerId: string;
    expires: number;
    candidates: (MatchCandidate & { providerId: string })[];
    stamps: Map<string, string>;
    identityStamps: Map<string, string>;
    input: MatchingInput;
    lookupHints: { title: string | null; systemId: string | null };
  };
  const jobs = new Map<string, Job>();
  const inflight = new Map<string, Promise<Awaited<ReturnType<typeof executeMatch>>>>();
  const automaticRequests = new Map<
    string,
    { options: string; promise: Promise<AutomaticOutcome> }
  >();
  const abort = new AbortController();
  let active = 0;
  let activeArtworkPreviews = 0;
  let listing: Promise<MatchingPluginDescription[]> | null = null;
  let pluginList: { expires: number; plugins: MatchingPluginDescription[] } | null = null;
  app.addHook('preClose', async () => {
    abort.abort();
    jobs.clear();
    const catalogCacheDirectory = join(context.dataDir, 'cache', 'matching-catalogs');
    await Promise.all([
      closeMatchingWorkers({ catalogCacheDirectory }),
      ...(context.matchingPluginsDir
        ? [closeMatchingWorkers({ directory: context.matchingPluginsDir, catalogCacheDirectory })]
        : []),
    ]);
  });
  async function plugins(): Promise<MatchingPluginDescription[]> {
    if (pluginList && pluginList.expires >= Date.now()) return pluginList.plugins;
    if (listing) return listing;
    listing = matchingJob(
      {
        operation: 'list',
        catalogCacheDirectory: join(context.dataDir, 'cache', 'matching-catalogs'),
        ...(context.matchingPluginsDir ? { directory: context.matchingPluginsDir } : {}),
      },
      { signal: abort.signal },
    )
      .then((result) => {
        pluginList = { expires: Date.now() + 60000, plugins: result.plugins };
        return result.plugins;
      })
      .finally(() => {
        listing = null;
      });
    return listing;
  }
  app.get('/api/v1/matching/plugins', async (request, reply) => {
    requireOwner(request, 'Only the server owner can manage matching');
    reply.header('cache-control', 'private, no-store');
    return { plugins: await plugins() };
  });
  app.post('/api/v1/sources/:sourceId/matches', async (request, reply) => {
    const actor = requireOwner(request, 'Only the server owner can run matching');
    const sourceId = (request.params as { sourceId: string }).sourceId;
    const options = matchBody(request.body ?? {});
    const outcome = options.autoSave
      ? await autoMatch(actor, sourceId, options, abort.signal)
      : null;
    const result = outcome?.saved
      ? await match(actor, sourceId, options, abort.signal)
      : (outcome?.result ?? (await match(actor, sourceId, options, abort.signal)));
    reply.header('cache-control', 'private, no-store');
    return outcome
      ? {
          ...result,
          automatic: { status: outcome.status, saved: outcome.saved, error: outcome.error },
        }
      : result;
  });
  function match(
    actor: Actor & { kind: 'user' },
    sourceId: string,
    options: InspectionOptions,
    signal: AbortSignal,
  ) {
    visibleSource(context, actor, sourceId);
    const key = JSON.stringify({
      sourceId,
      ownerId: actor.userId,
      selectionRevision: context.catalog.sourceMatches(sourceId).revision,
      ...options,
      ...(options.providerIds ? { providerIds: [...options.providerIds].sort() } : {}),
    });
    const existing = inflight.get(key);
    if (existing) return existing;
    const result = executeMatch(actor, sourceId, options, signal).finally(() => {
      inflight.delete(key);
    });
    inflight.set(key, result);
    return result;
  }
  async function executeMatch(
    actor: Actor & { kind: 'user' },
    sourceId: string,
    options: InspectionOptions,
    signal: AbortSignal,
  ) {
    const source = visibleSource(context, actor, sourceId);
    if (active >= 2)
      throw new DomainError('matching-busy', 429, 'Matching is busy. Try again shortly.');
    active++;
    try {
      const available = options.bundledLocalOnly ? [] : await plugins();
      if (
        options.providerIds?.some(
          (id) => !available.some((p) => p.id === id && p.kind === 'provider'),
        ) ||
        (options.managerId &&
          !available.some((p) => p.id === options.managerId && p.kind === 'manager'))
      )
        throw new DomainError('invalid-request', 400, 'Unknown matching plugin');
      const stamps = new Map<string, string>();
      const identityStamps = new Map<string, string>();
      try {
        stamps.set(source.id, await stamp(actor, source.id));
      } catch {
        /* Offline lookups can show filename hints, but cannot be saved as current. */
      }
      const selectedState = context.catalog.sourceMatches(source.id);
      const lookupHints = context.catalog.sourceLookupHints(source.id);
      const selected = selectedState.matches.find((match) => match.kind === 'metadata');
      const systemId = lookupHints.systemId ?? source.systemId;
      const selectedSystem = selected?.metadata.systemId ?? systemId;
      const input: MatchingInput = {
        name: source.displayName,
        systemId,
        online: !options.bundledLocalOnly && options.online,
        ...(options.allowExactNames ? { allowExactNames: true } : {}),
        companions: [],
        ...(selected && selectedSystem && (!systemId || selectedSystem === systemId)
          ? {
              selectedMetadata: {
                id: selected.id,
                revision: selectedState.revision,
                title: selected.title,
                systemId: selectedSystem,
                metadata: { ...selected.metadata },
              },
            }
          : {}),
        size: source.size,
      };
      const companions = context.catalog.matchingCompanions(
        source.rootId,
        source.relativePath,
        options.checksum,
      );
      for (const file of companions) {
        visibleSource(context, actor, file.id);
        const companion: MatchCompanion = { id: file.id, name: file.displayName };
        if (file.availability !== 'local') continue;
        try {
          stamps.set(file.id, await stamp(actor, file.id));
          if (/\.cht$/i.test(file.displayName)) {
            const local = await localSource(context, actor, file.id);
            companion.cheats = {
              count: normalizeCheats(await boundedFile(local.path, 256 * 1024)).count,
            };
          } else if (/\.json$/i.test(file.displayName)) {
            const local = await localSource(context, actor, file.id);
            const data: unknown = JSON.parse(
              (await boundedFile(local.path, 64 * 1024)).toString('utf8'),
            );
            if (data && typeof data === 'object' && !Array.isArray(data)) {
              const metadata = Object.fromEntries(
                Object.entries(data).filter(
                  ([key, value]) =>
                    [
                      'title',
                      'description',
                      'developer',
                      'publisher',
                      'year',
                      'genre',
                      'region',
                    ].includes(key) &&
                    typeof value === 'string' &&
                    value.length > 0 &&
                    value.length <= 4096,
                ),
              );
              if (Object.keys(metadata).length)
                companion.metadata = metadata as Record<string, string>;
            }
          } else if (/\.(bps|ups|ips)$/i.test(file.displayName)) {
            const local = await localSource(context, actor, file.id);
            const fingerprint = patchFingerprint(await boundedFile(local.path, 2 * 1024 * 1024));
            if (fingerprint) companion.patch = fingerprint;
          }
          input.companions.push(companion);
        } catch {
          /* An invalid or unavailable sidecar does not stop the game's other matches. */
        }
      }
      if (
        options.checksum &&
        !source.groupError &&
        ((source.groupMembers?.length ?? 1) <= 1 || /\.(cue|gdi)$/i.test(source.displayName))
      ) {
        const local = await localSource(context, actor, source.id);
        input.facts = await identifySource(context, source, local.path, signal, {
          actor,
          stamps: identityStamps,
        });
        const raw =
          input.facts.hashes.find(
            (hash) =>
              hash.verified &&
              ['raw', 'zip-member'].includes(hash.representation) &&
              hash.algorithm === 'md5',
          ) ?? input.facts.hashes.find((hash) => hash.verified && hash.algorithm === 'md5');
        if (raw) {
          input.md5 = raw.value;
          input.size = raw.size;
          const crc = input.facts.hashes.find(
            (hash) =>
              hash.verified &&
              hash.algorithm === 'crc32' &&
              hash.representation === raw.representation &&
              hash.size === raw.size,
          );
          if (crc) input.crc32 = crc.value;
        }
      }
      if (lookupHints.title) {
        input.facts ??= {
          version: 1,
          pluginIds: [],
          hashes: [],
          identifiers: [],
          names: [],
          warnings: [],
        };
        input.facts.names = [...new Set([lookupHints.title, ...input.facts.names])].slice(0, 32);
      }
      const result = await matchingJob(
        {
          operation: 'match',
          catalogCacheDirectory: join(context.dataDir, 'cache', 'matching-catalogs'),
          input,
          ...(!options.bundledLocalOnly && context.matchingPluginsDir
            ? { directory: context.matchingPluginsDir }
            : {}),
          ...(options.bundledLocalOnly
            ? { providerIds: ['org.ecs.local'] }
            : options.providerIds
              ? { providerIds: options.providerIds }
              : {}),
          ...(!options.bundledLocalOnly && options.managerId
            ? { managerId: options.managerId }
            : {}),
        },
        { signal },
      );
      const knownFiles = new Set(input.companions.map((file) => file.id));
      const badProviders = new Set(
        (result.result?.candidates ?? [])
          .filter((c) => c.fileId && !knownFiles.has(c.fileId))
          .map((c) => c.providerId),
      );
      const problems = [
        ...(result.result?.problems ?? []),
        ...Array.from(badProviders, (providerId) => ({ providerId, code: 'provider-failed' })),
      ];
      const matched = reconcileCandidates(
        input,
        (result.result?.candidates ?? []).filter((c) => !badProviders.has(c.providerId)),
      );
      const candidates = matched
        .sort(
          (left, right) =>
            automaticFillRank(input, right, matched) - automaticFillRank(input, left, matched) ||
            left.title.localeCompare(right.title, 'en') ||
            (left.url ?? left.fileId ?? left.providerId).localeCompare(
              right.url ?? right.fileId ?? right.providerId,
              'en',
            ),
        )
        .map((candidate) => ({ ...candidate, id: randomUUID() }));
      for (const [id, job] of jobs) if (job.expires < Date.now()) jobs.delete(id);
      while (jobs.size >= 128) {
        const oldest = jobs.keys().next().value;
        if (oldest === undefined) break;
        jobs.delete(oldest);
      }
      const requestId = randomUUID();
      jobs.set(requestId, {
        sourceId: source.id,
        ownerId: actor.userId,
        expires: Date.now() + 15 * 60000,
        candidates,
        stamps,
        identityStamps,
        input,
        lookupHints,
      });
      return { sourceId: source.id, requestId, plugins: result.plugins, candidates, problems };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError(
        'matching-unavailable',
        503,
        'Matching is unavailable. Check the installed provider and manager plugins.',
      );
    } finally {
      active--;
    }
  }

  async function stamp(actor: Actor, id: string): Promise<string> {
    const file = await localSource(context, actor, id);
    return (await sourceMetadata(file.path, id)).etag;
  }
  function proposal(sourceId: string, ownerId: string, requestId: string, candidateId: string) {
    const job = jobs.get(requestId);
    const candidate = job?.candidates.find((c) => c.id === candidateId);
    if (
      !job ||
      job.sourceId !== sourceId ||
      job.ownerId !== ownerId ||
      job.expires < Date.now() ||
      !candidate
    )
      throw new DomainError('not-found', 404, 'Matching request expired; find matches again');
    return {
      candidate,
      pendingLocalKinds: [
        ...new Set(
          job.candidates
            .filter(
              (candidate) =>
                candidate.fileId &&
                ['metadata', 'artwork'].includes(candidate.kind) &&
                candidate.metadata.imageKind !== 'pdf',
            )
            .map(matchSlot),
        ),
      ],
      async validate(actor: Actor) {
        const hints = context.catalog.sourceLookupHints(sourceId);
        if (hints.title !== job.lookupHints.title || hints.systemId !== job.lookupHints.systemId)
          throw new DomainError(
            'matching-selection-changed',
            409,
            'Lookup hints changed. Find matches again before saving.',
          );
        if (
          candidate.kind === 'artwork' &&
          candidate.metadata.matchEvidence === 'saved-selection'
        ) {
          const current = context.catalog.sourceMatches(sourceId);
          if (
            !job.input.selectedMetadata ||
            current.revision !== job.input.selectedMetadata.revision ||
            !current.matches.some(
              (match) => match.kind === 'metadata' && match.id === job.input.selectedMetadata?.id,
            )
          )
            throw new DomainError(
              'matching-selection-changed',
              409,
              'Saved game details changed. Find artwork again before saving.',
            );
        }
        for (const id of new Set([
          sourceId,
          ...job.identityStamps.keys(),
          ...(candidate.fileId ? [candidate.fileId] : []),
        ])) {
          if ((job.identityStamps.get(id) ?? job.stamps.get(id)) !== (await stamp(actor, id)))
            throw new DomainError(
              'matching-source-changed',
              409,
              'Source or companion changed. Find matches again before saving.',
            );
        }
      },
    };
  }
  async function resource(
    candidate: MatchCandidate & { providerId: string },
    sourceId: string,
    actor: Actor,
    _request: FastifyRequest,
    reply: FastifyReply | null,
    jobSignal?: AbortSignal,
    preview = false,
  ) {
    if ((preview ? activeArtworkPreviews : active) >= 2)
      throw new DomainError(
        'matching-busy',
        429,
        'Two matching jobs are already running. Try again shortly.',
      );
    if (preview) activeArtworkPreviews++;
    else active++;
    const cancelled = new AbortController();
    const disconnect = () => {
      if (reply && !reply.raw.writableEnded) cancelled.abort();
    };
    reply?.raw.once('close', disconnect);
    try {
      let bytes: Buffer;
      let fileName: string;
      let originKind: import('@ecs/domain').AssetKind | null = null;
      if (candidate.fileId) {
        const file = await localSource(context, actor, candidate.fileId);
        if (file.source.rootId !== visibleSource(context, actor, sourceId).rootId)
          throw new DomainError('not-found', 404, 'Selected companion unavailable');
        bytes = await boundedFile(
          file.path,
          candidate.kind === 'artwork'
            ? (candidate.metadata.artworkRole === 'manual' ? 8 : 2) * 1024 * 1024
            : candidate.kind === 'patch'
              ? 2 * 1024 * 1024
              : 256 * 1024,
        );
        fileName = file.source.displayName;
        originKind = file.source.kind;
      } else if (
        candidate.metadata.catalogRelease &&
        ['cheats', 'patch'].includes(candidate.kind)
      ) {
        const fetched = await matchingJob(
          {
            operation: 'catalog-resource',
            catalogResource: {
              release: candidate.metadata.catalogRelease,
              shardId: candidate.metadata.catalogShard ?? '',
              recordId: candidate.metadata.catalogRecord ?? '',
            },
            catalogCacheDirectory: join(context.dataDir, 'cache', 'matching-catalogs'),
            ...(context.matchingPluginsDir ? { directory: context.matchingPluginsDir } : {}),
          },
          {
            signal: AbortSignal.any([
              abort.signal,
              cancelled.signal,
              ...(jobSignal ? [jobSignal] : []),
            ]),
          },
        );
        ({ bytes, fileName } = verifyHostedResource(candidate, fetched));
      } else {
        const artwork =
          candidate.kind === 'artwork' &&
          candidate.providerId === 'org.ecs.libretro' &&
          isBuiltinArtworkUrl(candidate.url);
        const cheats =
          candidate.kind === 'cheats' &&
          candidate.providerId === 'org.ecs.cheats.libretro' &&
          candidate.url?.startsWith(
            'https://raw.githubusercontent.com/libretro/libretro-database/master/cht/',
          );
        if (!candidate.url || (!artwork && !cheats))
          throw new DomainError(
            'matching-resource-unavailable',
            404,
            'This provider does not supply downloadable content',
          );
        try {
          const fetched = await matchingJob(
            { operation: artwork ? 'artwork' : 'cheats', artworkUrl: candidate.url },
            {
              signal: AbortSignal.any([
                abort.signal,
                cancelled.signal,
                ...(jobSignal ? [jobSignal] : []),
              ]),
            },
          );
          const encoded = artwork ? fetched.artwork : fetched.file;
          if (!encoded) throw new Error('Missing content');
          bytes = Buffer.from(encoded, 'base64');
          fileName = decodeURIComponent(
            new URL(candidate.url).pathname.split('/').at(-1) ?? 'selected',
          );
        } catch {
          throw new DomainError(
            artwork ? 'artwork-unavailable' : 'cheats-unavailable',
            404,
            'Selected content is unavailable from this provider',
          );
        }
      }
      let contentType = 'application/octet-stream';
      if (candidate.kind === 'artwork') {
        const type =
          imageType(bytes) ??
          (candidate.metadata.artworkRole === 'manual' &&
          bytes.subarray(0, 5).toString('ascii') === '%PDF-'
            ? 'application/pdf'
            : null);
        if (!type)
          throw new DomainError(
            'unsupported-artwork',
            415,
            `Artwork "${fileName}" was rejected: ${describeRejectedArtwork(bytes)}. Covers must be PNG, JPEG or WebP; manuals may be PDF.`,
          );
        contentType = type;
      } else if (candidate.kind === 'cheats') {
        try {
          bytes = Buffer.from(normalizeCheats(bytes).text);
        } catch {
          throw new DomainError('unsupported-cheats', 415, 'Cheat file is invalid or unsupported');
        }
        contentType = 'text/plain; charset=utf-8';
      } else if (candidate.kind === 'patch' && !patchFingerprint(bytes))
        throw new DomainError('unsupported-patch', 415, 'Patch file is invalid or changed');
      return { bytes, contentType, fileName, originKind };
    } finally {
      if (preview) activeArtworkPreviews--;
      else active--;
      reply?.raw.removeListener('close', disconnect);
    }
  }
  registerSourceSelections(app, context, { proposal, resource }, onIdentityChanged);
  app.get(
    '/api/v1/sources/:sourceId/matches/:requestId/artwork/:candidateId',
    async (request, reply) => {
      const actor = requireOwner(request, 'Only the server owner can preview matching artwork');
      const params = request.params as { sourceId: string; requestId: string; candidateId: string };
      visibleSource(context, actor, params.sourceId);
      const selected = proposal(
        params.sourceId,
        actor.userId,
        params.requestId,
        params.candidateId,
      );
      if (selected.candidate.kind !== 'artwork')
        throw new DomainError('not-found', 404, 'Artwork not found');
      const content = await resource(
        selected.candidate,
        params.sourceId,
        actor,
        request,
        reply,
        undefined,
        true,
      );
      reply.header('cache-control', 'private, no-store');
      reply.header('x-content-type-options', 'nosniff');
      if (content.contentType === 'application/pdf')
        throw new DomainError('unsupported-artwork', 415, 'Save this manual to download its PDF');
      return reply.type(content.contentType).send(content.bytes);
    },
  );
  return {
    async inspect(actor, sourceId, options, signal) {
      signal.throwIfAborted();
      const result = await match(actor, sourceId, options, signal);
      const job = jobs.get(result.requestId);
      if (!job)
        throw new DomainError('matching-unavailable', 503, 'Matching inspection unavailable');
      return structuredClone({
        sourceId,
        input: job.input,
        stamps: Object.fromEntries(job.stamps),
        candidates: job.candidates,
        problems: result.problems,
      });
    },
    async validateInspection(actor, stamps) {
      for (const [id, expected] of Object.entries(stamps)) {
        if (expected !== (await stamp(actor, id)))
          throw new DomainError(
            'matching-source-changed',
            409,
            'Source or companion changed; inspect again',
          );
      }
    },
    readResource(actor, sourceId, candidate, signal) {
      visibleSource(context, actor, sourceId);
      return resource(candidate, sourceId, actor, {} as FastifyRequest, null, signal);
    },
    async prepareCatalogs(systemIds, signal) {
      for (let offset = 0; offset < Math.max(systemIds.length, 1); offset += 64) {
        signal.throwIfAborted();
        await matchingJob(
          {
            operation: 'catalog-sync',
            catalogSystems: systemIds.slice(offset, offset + 64),
            catalogCacheDirectory: join(context.dataDir, 'cache', 'matching-catalogs'),
            ...(context.matchingPluginsDir ? { directory: context.matchingPluginsDir } : {}),
          },
          { signal: AbortSignal.any([abort.signal, signal]), timeoutMs: 120000 },
        );
      }
    },
    autoMatch,
  };
  type AutomaticOutcome = Awaited<ReturnType<SourceMatchingService['autoMatch']>> & {
    result?: Awaited<ReturnType<typeof executeMatch>>;
  };
  function autoMatch(
    actor: Actor & { kind: 'user' },
    sourceId: string,
    options: ReturnType<typeof matchBody>,
    signal: AbortSignal,
  ): Promise<AutomaticOutcome> {
    const key = `${actor.userId}\0${sourceId}`;
    const optionKey = JSON.stringify({
      options,
      hints: context.catalog.sourceLookupHints(sourceId),
    });
    const previous = automaticRequests.get(key);
    if (previous?.options === optionKey) return previous.promise;
    const execute = () => executeAutomaticMatch(actor, sourceId, options, signal);
    const promise = (previous ? previous.promise.then(execute, execute) : execute()).finally(() => {
      if (automaticRequests.get(key)?.promise === promise) automaticRequests.delete(key);
    });
    automaticRequests.set(key, { options: optionKey, promise });
    return promise;
  }
  async function executeAutomaticMatch(
    actor: Actor & { kind: 'user' },
    sourceId: string,
    options: ReturnType<typeof matchBody>,
    signal: AbortSignal,
  ): Promise<AutomaticOutcome> {
    signal.throwIfAborted();
    const source = visibleSource(context, actor, sourceId);
    if (source.availability !== 'local')
      return {
        status: 'skipped',
        saved: 0,
        suggestions: 0,
        error: 'Server folder is offline or unavailable.',
      };
    const checksum =
      options.checksum &&
      !source.groupError &&
      ((source.groupMembers?.length ?? 1) <= 1 || /\.(cue|gdi)$/i.test(source.displayName));
    let result = await match(actor, sourceId, { ...options, checksum }, signal);
    let saved = context.catalog.sourceMatches(sourceId);
    let count = 0;
    let warning: string | null = null;
    const unavailable = new Set<string>();
    for (let attempt = 0; attempt < 11; attempt++) {
      signal.throwIfAborted();
      const remaining = result.candidates.filter(
        (candidate) =>
          !saved.matches.some((existing) => matchSlot(existing) === matchSlot(candidate)),
      );
      const pendingInput = jobs.get(result.requestId)?.input;
      const ranked = remaining.map((candidate) => ({
        candidate,
        rank:
          pendingInput && !unavailable.has(candidate.id)
            ? automaticFillRank(pendingInput, candidate, result.candidates)
            : 0,
      }));
      const highest = new Map<string, number>();
      for (const { candidate, rank } of ranked)
        highest.set(matchSlot(candidate), Math.max(highest.get(matchSlot(candidate)) ?? 0, rank));
      const preferred = ranked.filter(
        ({ candidate, rank }) => rank > 0 && highest.get(matchSlot(candidate)) === rank,
      );
      const slotCounts = new Map<string, number>();
      for (const { candidate } of preferred)
        slotCounts.set(matchSlot(candidate), (slotCounts.get(matchSlot(candidate)) ?? 0) + 1);
      const bestRank = Math.max(0, ...preferred.map(({ rank }) => rank));
      const systems = new Set(
        [
          ...saved.matches,
          ...preferred
            .filter(({ rank }) => bestRank < 3 || Math.floor(rank) === Math.floor(bestRank))
            .map(({ candidate }) => candidate),
        ]
          .map((candidate) => candidate.metadata.systemId)
          .filter(Boolean),
      );
      const candidate =
        pendingInput && systems.size <= 1
          ? preferred.find(
              ({ candidate, rank }) =>
                (slotCounts.get(matchSlot(candidate)) === 1 ||
                  (candidate.kind === 'metadata' && rank < 1) ||
                  (candidate.kind === 'artwork' &&
                    (candidate.metadata.artworkRole ?? 'front') === 'front')) &&
                (!candidate.metadata.systemId ||
                  !systems.size ||
                  systems.has(candidate.metadata.systemId)),
            )?.candidate
          : undefined;
      if (!candidate) break;
      const proposed = proposal(sourceId, actor.userId, result.requestId, candidate.id);
      await proposed.validate(actor);
      if (candidate.metadata.systemId && validateSystemIdentifier(candidate.metadata.systemId))
        throw new DomainError(
          'invalid-match',
          400,
          'The provider returned an invalid system identifier',
        );
      if (candidate.kind === 'rom' && !candidate.metadata.systemId) break;
      let file: Awaited<ReturnType<typeof resource>> | null = null;
      try {
        if (['artwork', 'patch', 'cheats'].includes(candidate.kind))
          file = await resource(candidate, sourceId, actor, {} as FastifyRequest, null, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (
          error instanceof DomainError &&
          [
            'artwork-unavailable',
            'matching-resource-unavailable',
            'unsupported-artwork',
            'unsupported-cheats',
            'unsupported-patch',
          ].includes(error.code)
        ) {
          warning = error.message;
          unavailable.add(candidate.id);
          continue;
        }
        throw error;
      }
      signal.throwIfAborted();
      await proposed.validate(actor);
      visibleSource(context, actor, sourceId);
      saved = context.catalog.saveSourceMatch(
        sourceId,
        saved.revision,
        candidate.kind,
        {
          id: candidate.id,
          providerId: candidate.providerId,
          kind: candidate.kind,
          title: candidate.title,
          confidence: candidate.confidence,
          metadata: candidate.metadata,
          originKind: file?.originKind ?? null,
          ...(candidate.fileId ? { originFileId: candidate.fileId } : {}),
          ...(candidate.url ? { originUrl: candidate.url } : {}),
          contentAvailable: !!file,
          contentType: file?.contentType ?? null,
          fileName: file?.fileName ?? null,
          updatedAt: new Date().toISOString(),
        },
        file?.bytes ?? null,
        actor.userId,
      );
      count++;
      if (['rom', 'metadata', 'artwork'].includes(candidate.kind)) {
        const organization = await runAutomaticOrganization(
          context,
          actor,
          sourceId,
          proposed.pendingLocalKinds.filter(
            (kind) => !saved.matches.some((match) => matchSlot(match) === kind),
          ),
        );
        if (organization?.warning) {
          warning = organization.warning;
          break;
        }
        if (organization?.status === 'moved' || candidate.kind === 'metadata')
          result = await match(actor, sourceId, { ...options, checksum }, signal);
      }
    }
    const remaining = result.candidates.filter(
      (candidate) =>
        !saved.matches.some((existing) => matchSlot(existing) === matchSlot(candidate)),
    );
    const missingDetails =
      !saved.matches.some((match) => match.kind === 'metadata') ||
      !saved.matches.some(
        (match) => match.kind === 'artwork' && (match.artworkRole ?? 'front') === 'front',
      );
    const primary = remaining.filter(
      (candidate) =>
        candidate.kind === 'metadata' ||
        candidate.kind === 'rom' ||
        (candidate.kind === 'artwork'
          ? (candidate.metadata.artworkRole ?? 'front') === 'front'
          : missingDetails),
    );
    const input = jobs.get(result.requestId)?.input;
    const warnings = input?.facts?.warnings ?? [];
    const discConflict = warnings.includes('disc-system-conflict')
      ? 'The embedded disc ID disagrees with this system. Review the system before matching.'
      : warnings.includes('disc-identifiers-conflict')
        ? 'The disc contains conflicting game IDs. Choose its catalog match explicitly.'
        : null;
    const status =
      primary.length || (result.problems.length && missingDetails) || warning || discConflict
        ? 'review'
        : saved.matches.length
          ? 'saved'
          : 'unmatched';
    let reason =
      discConflict ?? warning ?? (result.problems.length ? PROVIDERS_FAILED_REASON : null);
    if (!reason && status === 'review') {
      const metadata = primary.filter((candidate) => candidate.kind === 'metadata');
      reason =
        metadata.length > 1
          ? 'More than one catalog entry matches; review the game edition.'
          : metadata.length
            ? 'Suggested game details need a verified ID or an exact edition match.'
            : primary.some((candidate) => candidate.kind === 'artwork')
              ? 'Front-cover suggestions need a clearer game or edition match.'
              : 'A suggested match needs review.';
    }
    if (!reason && status === 'unmatched') {
      reason = warnings.includes('cue-jaguarcd-requires-catalog-or-explicit-match')
        ? 'Jaguar CD has no standard embedded game ID. Choose a catalog match or use an exact filename.'
        : warnings.includes('cue-secondary-track-iso-origin-unsupported')
          ? 'This secondary data track needs a supported filesystem origin to identify its game.'
          : input?.facts?.hashes.some((hash) => hash.verified)
            ? 'No catalog entry matches the verified ROM bytes.'
            : input?.facts?.identifiers.some((id) => id.verified)
              ? 'No catalog entry matches the disc ID.'
              : (source.groupMembers?.length ?? 1) > 1
                ? 'This multi-file disc has no supported identity yet.'
                : 'No catalog match was found; this file has no supported game ID yet.';
    }
    if (
      !reason &&
      status === 'saved' &&
      saved.matches.some((match) => match.kind === 'metadata') &&
      !saved.matches.some(
        (match) => match.kind === 'artwork' && (match.artworkRole ?? 'front') === 'front',
      )
    )
      reason = 'Game details are saved; no matching front cover was found.';
    return { status, saved: count, suggestions: remaining.length, error: reason, result };
  }
}

/** Plain words for why downloaded artwork bytes are not a supported image. */
export function describeRejectedArtwork(bytes: Buffer): string {
  if (!bytes.length) return 'the download was empty';
  const head = bytes.subarray(0, 16).toString('latin1');
  if (head.startsWith('GIF8')) return 'it is a GIF';
  if (head.startsWith('%PDF-')) return 'it is a PDF, which is only accepted as a manual';
  if (head.startsWith('RIFF') && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'it is a damaged or truncated WebP';
  if (bytes.subarray(4, 12).toString('latin1').startsWith('ftypavi')) return 'it is an AVIF';
  const text = bytes.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg')))
    return 'it is an SVG';
  if (text.startsWith('<')) return 'the source returned a web page instead of an image';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: looking for binary content.
  if (!/[\0-\x08\x0e-\x1f]/.test(text))
    return `the source returned ${bytes.length} bytes of text instead of an image`;
  return 'it is not a recognized image format';
}
