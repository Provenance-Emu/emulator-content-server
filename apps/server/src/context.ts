import type { RateLimiter } from '@ecs/auth';
import type { CatalogDatabase } from '@ecs/database';
import type { VirtualProviderRegistry } from '@ecs/storage';
import type { PlayerAssets } from './player-assets.js';
import type { PlayerManager } from './player-manager.js';
import type { PlayerProfileAssets } from './player-profiles.js';

export interface ServerContext {
  playerManager?: PlayerManager;
  player?: PlayerAssets;
  playerProfiles: ReadonlyMap<string, PlayerProfileAssets>;
  defaultPlayerProfileId: string | null;
  matchingPluginsDir?: string;
  automaticMatching?: boolean;
  matchingTools?: { sevenZip?: string; chdman?: string };
  catalog: CatalogDatabase;
  dataDir: string;
  webdavEnabled: boolean;
  /** Shares the server connects by itself. See `network-shares.ts`. */
  networkShares: import('./network-shares.js').NetworkShares;
  displayName: string;
  virtual: VirtualProviderRegistry;
  limiter: RateLimiter;
  /** Built web assets to serve under `/ui`, or null to serve no interface. */
  uiDir: string | null;
  /**
   * When false, every request needs a token. Set for a server that was started
   * facing the public internet, where the socket address is the proxy.
   */
  localTrust: boolean;
  /** This run's local owner key, or null when local owner sign-in is not offered. */
  localOwnerKey?: import('./local-owner-key.js').LocalOwnerKey | null;
  /** Set when the server was given an iCloud API token. See `icloud.ts`. */
  icloud?: import('./icloud.js').IcloudOptions;
  /** The HTTPS listener for browsers, when this run holds one. See `secure-listener.ts`. */
  secureAccess?: import('./secure-listener.js').SecureListener | null;
  /** Created on first use. See `blobGate` in `trash.ts`. */
  blobGate?: import('./trash.js').BlobGate;
}
