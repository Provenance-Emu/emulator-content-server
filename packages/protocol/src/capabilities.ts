import { API_MAJOR, API_MINOR, API_PATH } from './version.js';

export interface Capabilities {
  serverId?: string;
  protocol: {
    major: number;
    minor: number;
    path: string;
  };
  minClientVersion: string;
  features: {
    rangeRequests: boolean;
    multiRange: boolean;
    resumableUploads: boolean;
    changeFeed: boolean;
    changeStream?: boolean;
    indexedBrowse?: boolean;
    guestGrants: boolean;
    virtualFormats: string[];
    webdav: boolean;
    natTraversal: boolean;
    webPlayback?: boolean;
    playHistory?: boolean;
    /** The owner can bring saves in from iCloud. */
    icloudSaves?: boolean;
    romDownloadSummaries?: boolean;
    gameCompanions?: boolean;
    gameCopySelection?: boolean;
    sourceDetailsWrite?: boolean;
    /** The whole library in one answer with an ETag: `browseLibrarySnapshot`. */
    librarySnapshot?: boolean;
    /** The server wrote a local owner key this run, so `localSignIn` works from this computer. */
    localOwnerSignIn?: boolean;
    /** The server can connect a network share itself. */
    networkShares?: boolean;
  };
  limits: {
    maxUploadBytes: number;
    maxPageSize: number;
  };
  authentication: Array<'bearer' | 'bootstrap' | 'lan'>;
  /** Present once the server can say whether an owner account exists. */
  bootstrapped?: boolean;
}

export function buildCapabilities(input: {
  serverId?: string;
  maxUploadBytes: number;
  virtualFormats?: string[];
  bootstrapped?: boolean;
  /** True when this process will admit the local network without a token. */
  lanOpen?: boolean;
  /** True when this run wrote a local owner key. */
  localOwnerSignIn?: boolean;
  /** True when this server can connect a network share itself. */
  networkShares?: boolean;
  webdavEnabled?: boolean;
  webPlayback?: boolean;
  /** True when the server was given an iCloud API token. */
  icloudSaves?: boolean;
  /** Days a deleted game or file stays restorable. Omit when the server keeps no trash. */
  trashRetentionDays?: number;
  /** The HTTPS address for browsers, when this run serves one. */
  secureAccess?: {
    port: number;
    profilePath: string;
    certificatePath: string;
    fingerprint: string;
    names?: string[];
  };
}): Capabilities {
  return {
    ...(input.serverId ? { serverId: input.serverId } : {}),
    protocol: { major: API_MAJOR, minor: API_MINOR, path: API_PATH },
    minClientVersion: '0.1.0',
    features: {
      rangeRequests: true,
      multiRange: false,
      resumableUploads: true,
      changeFeed: true,
      changeStream: true,
      indexedBrowse: true,
      guestGrants: true,
      virtualFormats: input.virtualFormats ?? [],
      webdav: input.webdavEnabled === true,
      natTraversal: false,
      webPlayback: input.webPlayback === true,
      playHistory: true,
      ...(input.icloudSaves === true ? { icloudSaves: true } : {}),
      romDownloadSummaries: true,
      gameCompanions: true,
      gameCopySelection: true,
      sourceDetailsWrite: true,
      librarySnapshot: true,
      localOwnerSignIn: input.localOwnerSignIn === true,
      ...(input.networkShares === true ? { networkShares: true } : {}),
    },
    limits: {
      maxUploadBytes: input.maxUploadBytes,
      maxPageSize: 100,
    },
    authentication: input.lanOpen ? ['bearer', 'bootstrap', 'lan'] : ['bearer', 'bootstrap'],
    ...(input.bootstrapped === undefined ? {} : { bootstrapped: input.bootstrapped }),
    ...(input.trashRetentionDays === undefined
      ? {}
      : { trash: { retentionDays: input.trashRetentionDays } }),
    ...(input.secureAccess === undefined ? {} : { secureAccess: input.secureAccess }),
  };
}
