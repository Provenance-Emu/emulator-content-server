import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { hashToken, RateLimiter } from '@ecs/auth';
import { CatalogDatabase, type CatalogLimits } from '@ecs/database';
import { DomainError } from '@ecs/domain';
import { problem } from '@ecs/protocol';
import {
  type ChdProviderOptions,
  createChdProvider,
  ensureLayout,
  VirtualProviderRegistry,
  ZipProvider,
} from '@ecs/storage';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApiDocs } from './api-docs.js';
import { stopLibraryJobs } from './library-jobs.js';
import { closeLoopbackListener, holdLoopbackListener } from './loopback-listener.js';
import { PlayerManager, registerPlayerManagement } from './player-manager.js';
import { type PluginManagementBridge, registerPluginManagement } from './plugin-management.js';
import './actor.js';
import { registerJsonCompression } from './compression.js';
import type { ServerContext } from './context.js';
import { registerFolderWatchRoutes } from './folder-watch-routes.js';
import { FolderWatcher } from './folder-watcher.js';
import { sendProblem } from './http.js';
import { admitLocal, peerAddress, trayOrigin } from './local-access.js';
import { writeLocalOwnerKey } from './local-owner-key.js';
import { NetworkShares } from './network-shares.js';
import { loadPlayerAssets, registerPlayerAssets } from './player-assets.js';
import { loadPlayerCatalogSnapshot } from './player-catalog-file.js';
import { registerPlayerIsolation } from './player-isolation.js';
import { loadPlayerProfiles } from './player-profiles.js';
import { registerRoutes } from './routes.js';
import { registerSecureAccess } from './secure-access.js';
import { holdSecureListener, secureAddressNames } from './secure-listener.js';
import { registerServerUpdates, type ServerUpdates } from './server-updates.js';
import { type RetentionResult, scheduleRetention } from './trash.js';
import { davAuthenticator, isDavRequest, registerWebDav } from './webdav.js';
import { registerWebDavCredentials } from './webdav-credentials.js';
import { authenticateWorkflowPrincipal } from './workflow-auth.js';

export interface OpenServerOptions {
  dataDir: string;
  updates?: ServerUpdates;
  pluginManagement?: PluginManagementBridge;
  supervisedStartup?: { activated: Promise<void>; acceptingRequests: () => boolean };
  /** Trusted operator-installed matching provider and manager directory. */
  matchingPluginsDir?: string;
  /** Fill missing metadata and artwork after scans. Enabled by default. */
  automaticMatching?: boolean;
  /** Trusted native read adapters for identification only; omitted paths are discovered locally. */
  matchingTools?: { sevenZip?: string; chdman?: string };
  /** Optional operator-owned absolute native decoder path; omitted means ZIP only. */
  chdmanPath?: string;
  /** Process-runner injection for portable decoder tests. */
  chdProviderOptions?: ChdProviderOptions;
  displayName?: string;
  /** Injection for tests: how a network share is connected, and whether this server can. */
  networkShares?: { mounter: import('./network-shares.js').ShareMounter; supported: boolean };
  webdavEnabled?: boolean;
  uiDir?: string | null;
  /** Trusted static browser core directory; absent means no playback or filesystem probe. */
  playerDir?: string;
  /** Data-only browser player plugin registry. Nothing is executed by the server. */
  playerPluginsDir?: string;
  /** Operator-approved data-only catalog file and its expected canonical SHA-256 ID. */
  playerCatalogSnapshot?: { file: string; id: string };
  limits?: Partial<CatalogLimits>;
  logger?: boolean;
  loginLimit?: number;
  /** Defaults to true. Pass false when the process is bound for the public internet. */
  localTrust?: boolean;
  /** An API token for the apps' iCloud container. Without it the owner is not offered iCloud saves. */
  icloud?: import('./icloud.js').IcloudOptions;
}

declare module 'fastify' {
  interface FastifyInstance {
    runRetention: (now?: Date) => Promise<RetentionResult>;
  }
}

export async function openServer(options: OpenServerOptions): Promise<{
  app: FastifyInstance;
  catalog: CatalogDatabase;
  close: () => Promise<void>;
  /**
   * Writes `local-owner.key` in the data folder so the desktop app on this computer can sign in
   * as the owner without a password. Call it once the listener is bound, so a second process
   * that fails to start never replaces a running server's key. False when it is not offered:
   * a server without local trust, Windows, or a folder that cannot take the file.
   */
  offerLocalOwnerSignIn: () => Promise<boolean>;
  /**
   * Call after `listen`. Opens an HTTPS listener for browsers with a certificate from this
   * server's own local authority. The plain port and every API client are unaffected. False when
   * it could not be opened.
   */
  holdSecureAddress: (listen: { host: string; port: number }) => Promise<boolean>;
  /**
   * The HTTPS address this run serves, named for the home network, or null. `name` is the
   * covered name likeliest to be reachable from another device; `alternatives` are a few other
   * covered names, since the server cannot know which of them a device can resolve or route to.
   */
  secureAddress: () => {
    name: string;
    alternatives: string[];
    port: number;
    fingerprint: string;
  } | null;
  /**
   * Call after `listen` and before `offerLocalOwnerSignIn`. When the server listens beyond
   * loopback, also binds `127.0.0.1` on the same port so no other program can stand in for it
   * there. False when there was nothing to hold, local trust is off, or it could not be bound.
   */
  holdLoopback: () => Promise<boolean>;
  /** Purges what is past its date and collects unreferenced bytes. Also runs hourly. */
  runRetention: (now?: Date) => Promise<RetentionResult>;
}> {
  const selectedCatalog =
    options.playerCatalogSnapshot === undefined
      ? undefined
      : await loadPlayerCatalogSnapshot(
          options.playerCatalogSnapshot.file,
          options.playerCatalogSnapshot.id,
        );
  const player =
    options.playerDir === undefined ? undefined : await loadPlayerAssets(options.playerDir);
  const profiles = await loadPlayerProfiles(options.playerPluginsDir, player);
  await ensureLayout(options.dataDir);
  const dataDir = await realpath(options.dataDir);
  const virtual = new VirtualProviderRegistry([
    new ZipProvider(),
    ...(options.chdmanPath === undefined
      ? []
      : [await createChdProvider(options.chdmanPath, options.chdProviderOptions)]),
  ]);
  let catalog: CatalogDatabase;
  try {
    catalog = new CatalogDatabase(join(dataDir, 'library.sqlite'), options.limits);
  } catch (error) {
    await virtual.close();
    throw error;
  }
  const context: ServerContext = {
    catalog,
    automaticMatching: options.automaticMatching !== false,
    ...(options.matchingPluginsDir ? { matchingPluginsDir: options.matchingPluginsDir } : {}),
    ...(options.matchingTools || options.chdmanPath
      ? {
          matchingTools: {
            ...options.matchingTools,
            ...(options.chdmanPath ? { chdman: options.chdmanPath } : {}),
          },
        }
      : {}),
    player,
    playerProfiles: profiles.items,
    defaultPlayerProfileId: profiles.defaultProfileId,
    dataDir,
    webdavEnabled: options.webdavEnabled === true,
    networkShares: options.networkShares
      ? new NetworkShares(dataDir, options.networkShares.mounter, options.networkShares.supported)
      : new NetworkShares(dataDir),
    displayName: options.displayName ?? 'Emulation Server',
    virtual,
    limiter: new RateLimiter(options.loginLimit ?? 10, 60_000),
    uiDir: options.uiDir ?? null,
    localTrust: options.localTrust !== false,
    localOwnerKey: null,
    ...(options.icloud?.apiToken ? { icloud: options.icloud } : {}),
  };
  context.playerManager = new PlayerManager(context, profiles.items, selectedCatalog?.entries);
  try {
    await context.playerManager.initialize();
  } catch (error) {
    catalog.close();
    await virtual.close();
    throw error;
  }
  let app: FastifyInstance;
  try {
    // Startup owns this catalog under the single-server ownership assumption:
    // pending scans belong to an abandoned run. Auxiliary catalog opens must
    // preserve active scans and never perform this recovery.
    catalog.recoverInterruptedRootScans();
    app = await buildApp(
      context,
      options.logger ?? false,
      options.supervisedStartup,
      options.pluginManagement,
    );
    registerServerUpdates(app, options.updates);
  } catch (error) {
    await virtual.close();
    catalog.close();
    throw error;
  }
  // preClose runs before Fastify waits for active requests. Abort native work
  // here so an active entry request cannot hold shutdown until its deadline.
  app.addHook('preClose', async () => {
    await virtual.close();
  });
  app.addHook('onClose', async () => {
    catalog.close();
  });
  let loopback: import('node:http').Server | null = null;
  /** The host the secure listener was bound to, preferred when the certificate covers it. */
  let secureHost: string | undefined;
  let secureOpening: Promise<boolean> | null = null;
  /** Set once shutdown starts, so no secure listener opens after it. */
  let closing = false;
  return {
    app,
    catalog,
    holdLoopback: async () => {
      if (!context.localTrust || loopback) return loopback !== null;
      loopback = await holdLoopbackListener(app);
      return loopback !== null;
    },
    /**
     * Opens the HTTPS address for browsers on `port` beside the plain one. False when it could
     * not be opened; the server keeps running on plain HTTP either way.
     */
    holdSecureAddress: async (listen: { host: string; port: number }) => {
      if (closing) return false;
      if (context.secureAccess) return true;
      // Calls made while one is opening share it, so a second listener is never bound and lost.
      if (!secureOpening) {
        secureHost = listen.host.replace(/^\[|\]$/g, '').toLowerCase();
        secureOpening = holdSecureListener(app, {
          dataDir,
          label: context.catalog.server().displayName,
          host: listen.host,
          port: listen.port,
        })
          .then((listener) => {
            context.secureAccess = listener;
            return listener !== null;
          })
          .finally(() => {
            secureOpening = null;
          });
      }
      return secureOpening;
    },
    secureAddress: () => {
      const secure = context.secureAccess;
      if (!secure) return null;
      return {
        ...secureAddressNames(secure.names(), secureHost),
        port: secure.port,
        fingerprint: secure.material().authorityFingerprint,
      };
    },
    offerLocalOwnerSignIn: async () => {
      if (!context.localTrust || context.localOwnerKey) return !!context.localOwnerKey;
      context.localOwnerKey = await writeLocalOwnerKey(dataDir);
      return context.localOwnerKey !== null;
    },
    close: async () => {
      await context.localOwnerKey?.remove();
      await closeLoopbackListener(loopback);
      loopback = null;
      closing = true;
      // A listener still opening binds after this, so wait for it and close it too.
      await secureOpening?.catch(() => false);
      await context.secureAccess?.close();
      context.secureAccess = null;
      await app.close();
    },
    runRetention: (now) => app.runRetention(now),
  };
}

export async function buildApp(
  context: ServerContext,
  logger = false,
  startup?: OpenServerOptions['supervisedStartup'],
  pluginManagement?: PluginManagementBridge,
): Promise<FastifyInstance> {
  context.catalog.ensureServer(context.displayName);
  const app = Fastify({
    logger: logger
      ? {
          level: 'info',
          redact: {
            paths: ['req.headers.authorization', 'req.headers.cookie'],
            censor: '[redacted]',
          },
        }
      : false,
    genReqId(request) {
      const header = request.headers['x-request-id'];
      if (typeof header === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(header)) return header;
      return randomUUID();
    },
    bodyLimit: 1024 * 1024,
  });
  registerJsonCompression(app);
  app.decorateRequest('actor', null);
  app.decorateRequest('investigator', null);
  app.decorateRequest('workflowPrincipal', null);
  if (startup) {
    app.addHook('onRequest', async (_request, reply) => {
      if (!startup.acceptingRequests()) {
        return reply.code(503).send({ status: 503, title: 'Server restarting' });
      }
    });
  }
  // A generous socket ceiling also bounds invalid bearer attempts before authentication.
  // Keep scanning traffic from consuming the web interface's request budget.
  // DAV's much smaller failed-login budget remains independent of successful reads.
  await app.register(rateLimit, {
    global: false,
    max: 6000,
    timeWindow: 60_000,
    keyGenerator(request) {
      const path = (request.raw.url ?? request.url).split('?', 1)[0] ?? '';
      const traffic = isDavRequest(path)
        ? 'dav'
        : path === '/ui' || path.startsWith('/ui/')
          ? 'ui'
          : 'api';
      return `${traffic}:${peerAddress(request)}`;
    },
    errorResponseBuilder: () => new DomainError('rate-limited', 429, 'Too many requests'),
  });
  app.addHook('onRequest', app.rateLimit());
  app.addContentTypeParser(
    'application/octet-stream',
    { bodyLimit: context.catalog.limits.maxUploadBytes },
    (_request, payload, done) => {
      done(null, payload);
    },
  );
  const authenticateDav = davAuthenticator(context);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    if (isDavRequest(request.raw.url ?? request.url)) {
      if (!context.webdavEnabled) return reply.code(404).send({ status: 404, title: 'Not Found' });
      return authenticateDav(request, reply);
    }
    const origin = request.headers.origin;
    if (trayOrigin(typeof origin === 'string' ? origin : undefined)) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'origin');
      reply.header('access-control-expose-headers', 'etag, content-range, retry-after');
      reply.header(
        'access-control-allow-headers',
        'authorization, content-type, accept, idempotency-key, if-none-match, if-match, if-range, range, content-range',
      );
      reply.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
      if (request.method === 'OPTIONS') return reply.status(204).send();
    }
    request.actor = null;
    request.workflowPrincipal = null;
    const header = request.headers.authorization;
    if (request.routeOptions.url?.startsWith('/api/v1/investigator/')) {
      const token = /^Bearer\s+(\S+)$/.exec(header ?? '')?.[1];
      const investigator = token && context.catalog.investigators.authenticate(hashToken(token));
      if (!investigator)
        throw new DomainError('unauthorized', 401, 'Investigator token is invalid or expired');
      request.investigator = investigator;
      return;
    }
    // The iCloud reader's ticket is not a catalog token. Its routes check it themselves and take
    // no other identity, so nothing here admits the caller as anyone.
    if (request.routeOptions.url?.startsWith('/api/v1/icloud/reader/')) return;
    if (header) {
      const match = /^Bearer\s+(\S+)$/.exec(header);
      if (!match?.[1]) throw new DomainError('unauthorized', 401, 'Bearer token is required');
      const actor = context.catalog.authenticate(hashToken(match[1]));
      if (!actor) {
        const principal = authenticateWorkflowPrincipal(context, hashToken(match[1]));
        if (
          principal &&
          request.routeOptions.url?.startsWith('/api/v1/workflow-workers/') &&
          request.routeOptions.url !== '/api/v1/workflow-workers/enroll'
        ) {
          request.workflowPrincipal = principal;
          return;
        }
        throw new DomainError('unauthorized', 401, 'Token is invalid or expired');
      }
      request.actor = actor;
      return;
    }
    request.actor = admitLocal(context, request);
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) return sendProblem(reply, error, request);
    const statusCode =
      typeof error === 'object' && error && 'statusCode' in error ? Number(error.statusCode) : 500;
    if (statusCode >= 400 && statusCode < 500) {
      return reply
        .status(statusCode)
        .type('application/problem+json')
        .send(
          problem({
            code: statusCode === 413 ? 'quota-exceeded' : 'invalid-body',
            title: statusCode === 413 ? 'Payload Too Large' : 'Bad Request',
            status: statusCode,
            instance: request.url,
            requestId: request.id,
          }),
        );
    }
    request.log.error({ err: error }, 'request failed');
    return reply
      .status(500)
      .type('application/problem+json')
      .send(
        problem({
          code: 'internal',
          title: 'Internal Server Error',
          status: 500,
          instance: request.url,
          requestId: request.id,
        }),
      );
  });
  const folderWatcher = new FolderWatcher(context.catalog);
  const collectWorkflowArtifacts = () => {
    if (startup && !startup.acceptingRequests()) return;
    try {
      context.catalog.investigators.expireRuns();
      context.catalog.workflowProposals.collectWorkflowArtifacts();
    } catch {
      app.log.warn('Workflow artifact collection deferred');
    }
  };
  const retention = scheduleRetention(context, (message) => app.log.warn(message));
  app.decorate('runRetention', retention.run);
  const workflowCollection = setInterval(collectWorkflowArtifacts, 3_600_000);
  workflowCollection.unref();
  const startBackgroundWork = () => {
    collectWorkflowArtifacts();
    // Saved shares are reconnected first so their folders are not read as unplugged.
    // A NAS that is slow to answer must not hold up every other folder.
    void Promise.race([context.networkShares.start(), sleep(20_000, undefined, { ref: false })])
      .catch(() => undefined)
      .then(() => folderWatcher.reconcile());
    void retention.run().catch(() => app.log.warn('Trash retention deferred'));
  };
  app.addHook('onReady', async () => {
    if (startup) {
      void startup.activated
        .then(startBackgroundWork)
        .catch((error: unknown) =>
          app.log.error({ err: error }, 'could not start background work'),
        );
    } else {
      startBackgroundWork();
    }
  });
  app.addHook('preClose', async () => {
    clearInterval(workflowCollection);
    await retention.stop();
    await stopLibraryJobs(context.catalog);
    await folderWatcher.close();
    await context.networkShares.close();
  });
  registerFolderWatchRoutes(app, context, folderWatcher);
  registerWebDav(app, context);
  registerApiDocs(app);
  registerSecureAccess(app, context);
  registerRoutes(app, context, (rootId) => folderWatcher.reconcile(rootId), startup?.activated);
  registerPluginManagement(app, context, pluginManagement);
  registerPlayerManagement(app, context);
  registerPlayerIsolation(app, context);
  registerPlayerAssets(app, context);
  registerWebDavCredentials(app, context);
  return app;
}
