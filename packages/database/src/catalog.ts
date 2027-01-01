import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SourceArtworkRole, SourceMatchRecord, SourceMatchState } from '@ecs/domain';
import {
  type Actor,
  type AssetKind,
  type AssetRecord,
  type ContentRootRecord,
  DomainError,
  type GuestCapability,
  type ItemPermission,
  type ItemRecord,
  isSaveAssetKind,
  type LibraryRecord,
  type LibraryRole,
  SOURCE_DETAIL_KEYS,
  type SourceAvailability,
  type SourceDetails,
  type SourceFileRecord,
} from '@ecs/domain';
import { BrowseReader } from './browse-reader.js';
import { InvestigatorRepository } from './investigators.js';
import {
  type BrowsePosition,
  type BrowseSelection,
  browseKeys,
  browsePlays,
  browseRomDownloads,
  browseSystemCounts,
  type ContentRootSummaryRecord,
  type PlayedRecord,
  type PlayFacts,
  type RootSummaryFilter,
  recordPlay,
} from './library-browse.js';
import { LibraryJobRepository } from './library-jobs.js';
import {
  type GameForDigest,
  gameForMd5,
  gameForRomFile,
  importedSaveKeys,
  liveSaveWithDigest,
  recordSaveImport,
  type SaveImportRecord,
} from './save-imports.js';
import { pendingMigrations } from './schema.js';
import {
  companionDirectory,
  companionExtension,
  companionSelection,
  companionStem,
} from './source-companions.js';
import {
  matchingIdentification,
  saveMatchingIdentification,
  sourceMatchColumns,
  sourceMatchContent,
  sourceMatchContentDigest,
  sourceMatches,
  writeSourceMatch,
} from './source-matches.js';
import {
  type PurgeResult,
  purgeDate,
  type TrashEntryRecord,
  type TrashPosition,
  TrashRepository,
} from './trash.js';
import { WorkflowApplicationRepository } from './workflow-applications.js';
import { workflowDigest } from './workflow-data.js';
import { WorkflowIdentityRepository } from './workflow-identities.js';
import { WorkflowProposalRepository } from './workflow-proposals.js';
import { WorkflowRunRepository } from './workflow-runs.js';

/** Filesystem facts stay internal and never appear in API source records. */
export interface SourceInspection {
  relativePath: string;
  displayName: string;
  size: number;
  blocks: number;
  kind: string;
  systemId: string | null;
  availability: SourceAvailability;
  groupAnchor?: string | null;
  groupMembers?: string[];
  groupError?: string | null;
  filesystemIdentity?: string | null;
  mtimeMs?: number | null;
}

export interface SourceOrganizationPolicy {
  sourceRootId: string;
  libraryId: string | null;
  targetRootId: string;
  sourceRootPath: string;
  targetRootPath: string;
  mode: 'copy' | 'move';
  enabledBy: string;
  enabledAt: string;
}
export interface SourceOrganizationCopy {
  copySourceId: string;
  originalIdentity: string;
  copyIdentity: string;
  sha256: string;
}
interface OrganizationCopyInput {
  sourceRootId: string;
  originalIdentity: string;
  sha256: string;
}
interface SourceTransferInput {
  sourceId: string;
  targetRootId: string;
  actorId: string;
  file: SourceInspection;
  organizationCopy?: OrganizationCopyInput;
}

export interface CatalogLimits {
  maxUploadBytes: number;
  maxLibraryBytes: number;
  sessionTtlMs: number;
}

export interface ChangeRecord {
  cursor: number;
  entityType: string;
  entityId: string;
  op: 'upsert' | 'delete';
  libraryId: string | null;
  itemId: string | null;
  sensitive: boolean;
  recordedAt: string;
}

export interface StorageLocationRecord {
  id: string;
  label: string;
  path: string;
  createdAt: string;
}

export interface WebDavCredentialRecord {
  id: string;
  name: string;
  username: string;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface UploadRecord {
  id: string;
  userId: string | null;
  guestGrantId: string | null;
  libraryId: string | null;
  received: number;
  state: string;
  assetId: string | null;
}

interface UserSecret {
  id: string;
  username: string;
  passwordHash: string;
  isOwner: boolean;
}

const DEFAULT_LIMITS: CatalogLimits = {
  maxUploadBytes: 32 * 1024 * 1024 * 1024,
  maxLibraryBytes: 512 * 1024 * 1024 * 1024,
  sessionTtlMs: 12 * 60 * 60 * 1000,
};

function nowIso(): string {
  return new Date().toISOString();
}

function assertLocationLabel(label: string): void {
  if (label.trim() !== label || label.length < 1 || label.length > 80 || /[\\/]/.test(label)) {
    throw new DomainError('invalid-location', 400, 'A location label must be 1-80 characters');
  }
}

function mapStorageLocation(row: StorageLocationRow): StorageLocationRecord {
  return { id: row.id, label: row.label, path: row.path, createdAt: row.created_at };
}

function futureIso(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

export class CatalogDatabase {
  readonly limits: CatalogLimits;
  readonly libraryJobs: LibraryJobRepository;
  private readonly trash: TrashRepository;
  readonly workflowRuns: WorkflowRunRepository;
  readonly workflowProposals: WorkflowProposalRepository;
  readonly investigators: InvestigatorRepository;
  readonly workflowIdentities: WorkflowIdentityRepository;
  readonly workflowApplications: WorkflowApplicationRepository;
  private readonly db: DatabaseSync;
  private readonly rememberedTtlMs: number;

  private readonly browseReader = new BrowseReader();
  private deviceUsageWrites = 0;

  constructor(
    filename: string,
    limits: Partial<CatalogLimits> = {},
    options: { readOnly?: boolean } = {},
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    // An explicit operator limit also caps opt-in sessions.
    const month = 30 * 86_400_000;
    this.rememberedTtlMs = Math.min(limits.sessionTtlMs ?? month, month);
    this.db = new DatabaseSync(filename, options);
    try {
      this.db.exec('PRAGMA foreign_keys = ON');
      if (!options.readOnly) this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = FULL');
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.function('ecs_browse_fold', { deterministic: true }, (value) =>
        String(value ?? '')
          .normalize('NFC')
          .toLowerCase(),
      );
      this.db.function('ecs_recovery_name', { deterministic: true }, (value) =>
        String(value ?? '')
          .replace(/(?<=.)\.[^./]+$/, '')
          .normalize('NFD')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]/gu, ''),
      );
      this.db.function('ecs_companion_parent', { deterministic: true }, (value) =>
        companionDirectory(String(value ?? '')),
      );
      this.db.function('ecs_sha256', { deterministic: true }, (value) =>
        value instanceof Uint8Array ? createHash('sha256').update(value).digest('hex') : null,
      );
      this.db.function('ecs_companion_stem', { deterministic: true }, (value) =>
        companionStem(String(value ?? '')),
      );
      this.db.function('ecs_companion_extension', { deterministic: true }, (value) =>
        companionExtension(String(value ?? '')),
      );
      this.db.function(
        'ecs_workflow_stamp',
        { deterministic: true },
        (root, path, size, identity, mtime) => workflowDigest([root, path, size, identity, mtime]),
      );
      if (options.readOnly) {
        // Keep frequently visited index pages between reads of a large library.
        this.db.exec('PRAGMA cache_size = -65536');
      } else this.migrate();
      this.libraryJobs = new LibraryJobRepository(this.db);
      this.trash = new TrashRepository(this.db, {
        transaction: (fn) => this.transaction(fn),
        change: (entityType, entityId, libraryId, itemId, sensitive, recordedAt, deviceId) =>
          this.insertChange(
            entityType,
            entityId,
            'upsert',
            libraryId,
            itemId,
            sensitive,
            recordedAt,
            deviceId,
          ),
        audit: (actorId, action, resourceType, resourceId) =>
          this.insertAudit(actorId, action, resourceType, resourceId, {}),
        librarySize: (libraryId) => this.librarySize(libraryId),
        maxLibraryBytes: this.limits.maxLibraryBytes,
      });
      this.workflowRuns = new WorkflowRunRepository(this.db);
      this.workflowProposals = new WorkflowProposalRepository(this.db);
      this.investigators = new InvestigatorRepository(this.db);
      this.workflowIdentities = new WorkflowIdentityRepository(this.db);
      this.workflowApplications = new WorkflowApplicationRepository(
        this.db,
        this.workflowProposals,
        this.workflowRuns,
        (sourceId, actorId, action, detail) => {
          const source = this.getSource(sourceId);
          if (!source) throw new DomainError('not-found', 404, 'Source unavailable');
          this.insertChange(
            'source',
            sourceId,
            'upsert',
            source.libraryId,
            null,
            sensitiveKind(source.kind),
            nowIso(),
            null,
          );
          this.insertAudit(actorId, action, 'source', sourceId, detail);
        },
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.browseReader.close();
    this.db.close();
  }

  integrity(): string {
    const row = this.db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    return row.integrity_check;
  }

  backupTo(destination: string): void {
    this.db.exec('PRAGMA wal_checkpoint(FULL)');
    this.db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
  }

  blobHashes(): string[] {
    return this.blobPlacements().map((blob) => blob.sha256);
  }

  blobPlacements(): { sha256: string; locationId: string | null }[] {
    const rows = this.db.prepare('SELECT sha256, location_id FROM blobs').all() as Array<{
      sha256: string;
      location_id: string | null;
    }>;
    return rows.map((row) => ({ sha256: row.sha256, locationId: row.location_id }));
  }

  blobRecord(sha256: string): { sha256: string; locationId: string | null } | null {
    const row = this.one<{ sha256: string; location_id: string | null }>(
      'SELECT sha256, location_id FROM blobs WHERE sha256 = ?',
      sha256,
    );
    if (!row) return null;
    return { sha256: row.sha256, locationId: row.location_id };
  }

  ensureServer(displayName: string): {
    serverId: string;
    displayName: string;
    bootstrapped: boolean;
  } {
    const existing = this.one<{
      server_id: string;
      display_name: string;
      bootstrapped_at: string | null;
    }>('SELECT server_id, display_name, bootstrapped_at FROM server_state WHERE id = 1');
    if (existing) {
      return {
        serverId: existing.server_id,
        displayName: existing.display_name,
        bootstrapped: existing.bootstrapped_at !== null,
      };
    }
    const createdAt = nowIso();
    this.db
      .prepare(
        'INSERT INTO server_state (id, server_id, display_name, bootstrapped_at, created_at) VALUES (1, ?, ?, NULL, ?)',
      )
      .run(randomUUID(), displayName, createdAt);
    return this.serverRow();
  }

  server(): { serverId: string; displayName: string; bootstrapped: boolean } {
    return this.serverRow();
  }

  accessPolicy(): { mode: 'lan' | 'token' | 'subnets'; subnets: string[] } {
    const row = this.one<{ access_mode: string; access_subnets: string }>(
      'SELECT access_mode, access_subnets FROM server_state WHERE id = 1',
    );
    if (!row) throw new DomainError('uninitialized', 500, 'Server state is missing');
    const mode =
      row.access_mode === 'token' || row.access_mode === 'subnets' ? row.access_mode : 'lan';
    let subnets: string[] = [];
    try {
      const parsed = JSON.parse(row.access_subnets) as unknown;
      if (Array.isArray(parsed)) {
        subnets = parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      subnets = [];
    }
    return { mode, subnets };
  }

  setAccessPolicy(input: {
    mode: 'lan' | 'token' | 'subnets';
    subnets: string[];
    actorId: string;
  }): void {
    if (input.mode !== 'lan' && input.mode !== 'token' && input.mode !== 'subnets') {
      throw new DomainError('invalid-body', 400, 'Access mode must be lan, token, or subnets');
    }
    this.db
      .prepare('UPDATE server_state SET access_mode = ?, access_subnets = ? WHERE id = 1')
      .run(input.mode, JSON.stringify(input.subnets));
    this.insertAudit(input.actorId, 'set-access', 'server', null, {
      mode: input.mode,
      subnets: input.subnets.join(' '),
    });
  }

  /** Rehydrate current account rights for durable work, without retaining a bearer token. */
  actorForUser(userId: string): (Actor & { kind: 'user' }) | null {
    const user = this.one<{ id: string; username: string; is_owner: number }>(
      'SELECT id,username,is_owner FROM users WHERE id=?',
      userId,
    );
    if (!user) return null;
    return {
      kind: 'user',
      userId: user.id,
      username: user.username,
      isOwner: user.is_owner === 1,
      tokenKind: 'session',
      deviceId: null,
      scopes: user.is_owner === 1 ? ['read', 'write', 'admin'] : ['read', 'write'],
    };
  }

  /**
   * The account a trusted socket acts as. `owner` is this machine. `member` can
   * browse the library. Mutations require a credential with write access.
   */
  localActor(level: 'owner' | 'member'): Actor | null {
    const owner = this.one<{ id: string; username: string }>(
      'SELECT id, username FROM users WHERE is_owner = 1 LIMIT 1',
    );
    if (!owner) return null;
    if (level === 'owner') {
      return {
        kind: 'user',
        userId: owner.id,
        username: owner.username,
        isOwner: true,
        tokenKind: 'session',
        deviceId: null,
        scopes: ['read', 'write', 'admin'],
      };
    }
    return {
      kind: 'user',
      userId: owner.id,
      username: owner.username,
      isOwner: false,
      tokenKind: 'session',
      deviceId: null,
      scopes: ['read'],
      localTrust: true,
    };
  }

  listUsers(): Array<{ id: string; username: string; isOwner: boolean; createdAt: string }> {
    const rows = this.db
      .prepare('SELECT id, username, is_owner, created_at FROM users ORDER BY created_at')
      .all() as Array<{ id: string; username: string; is_owner: number; created_at: string }>;
    return rows.map((row) => ({
      id: row.id,
      username: row.username,
      isOwner: row.is_owner === 1,
      createdAt: row.created_at,
    }));
  }

  /**
   * Replaces a password and ends that account's other sessions. The hash is the
   * only form stored, and the audit row records that a password changed.
   */
  setPassword(
    userId: string,
    passwordHash: string,
    actorId: string,
    keepTokenHash: string | null,
  ): boolean {
    return this.transaction(() => {
      const result = this.db
        .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
        .run(passwordHash, userId);
      if (result.changes === 0) return false;
      this.db
        .prepare(
          `UPDATE sessions SET revoked_at = ?
           WHERE user_id = ? AND revoked_at IS NULL AND token_hash != COALESCE(?, '')`,
        )
        .run(nowIso(), userId, keepTokenHash);
      this.db
        .prepare(
          'UPDATE webdav_credentials SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        )
        .run(nowIso(), userId);
      this.insertAudit(actorId, 'set-password', 'user', userId, {});
      return true;
    });
  }

  saveBootstrapHash(hash: string): void {
    this.db.exec('DELETE FROM bootstrap_tokens');
    this.db
      .prepare('INSERT INTO bootstrap_tokens (token_hash, created_at) VALUES (?, ?)')
      .run(hash, nowIso());
  }

  hasBootstrapToken(): boolean {
    return (
      this.one<{ token_hash: string }>('SELECT token_hash FROM bootstrap_tokens') !== undefined
    );
  }

  bootstrap(input: {
    bootstrapTokenHash: string;
    username: string;
    passwordHash: string;
    sessionHash: string;
    libraryName: string;
  }): { userId: string; libraryId: string; expiresAt: string } {
    return this.transaction(() => {
      const token = this.one<{ token_hash: string }>(
        'SELECT token_hash FROM bootstrap_tokens WHERE token_hash = ?',
        input.bootstrapTokenHash,
      );
      if (!token) throw new DomainError('invalid-bootstrap', 401, 'Bootstrap token is invalid');
      if (this.one('SELECT id FROM users')) {
        throw new DomainError('already-bootstrapped', 409, 'This server already has an owner');
      }
      const createdAt = nowIso();
      const userId = randomUUID();
      const libraryId = randomUUID();
      this.db
        .prepare(
          'INSERT INTO users (id, username, password_hash, is_owner, created_at) VALUES (?, ?, ?, 1, ?)',
        )
        .run(userId, input.username, input.passwordHash, createdAt);
      this.db
        .prepare(
          'INSERT INTO libraries (id, name, owner_id, revision, created_at) VALUES (?, ?, ?, 1, ?)',
        )
        .run(libraryId, input.libraryName, userId, createdAt);
      this.db
        .prepare(
          'INSERT INTO memberships (library_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(libraryId, userId, 'owner', createdAt);
      this.db.prepare('DELETE FROM bootstrap_tokens').run();
      this.db.prepare('UPDATE server_state SET bootstrapped_at = ? WHERE id = 1').run(createdAt);
      const expiresAt = this.insertSession(userId, input.sessionHash, createdAt);
      this.insertAudit(userId, 'bootstrap', 'user', userId, {});
      this.insertChange('library', libraryId, 'upsert', libraryId, null, false, createdAt, null);
      return { userId, libraryId, expiresAt };
    });
  }

  findUser(username: string): UserSecret | null {
    const row = this.one<{
      id: string;
      username: string;
      password_hash: string;
      is_owner: number;
    }>('SELECT id, username, password_hash, is_owner FROM users WHERE username = ?', username);
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      isOwner: row.is_owner === 1,
    };
  }

  recordAuthFailure(username: string): void {
    this.insertAudit(null, 'login-failed', 'user', null, { username });
  }

  createSession(userId: string, sessionHash: string, remember = false): { expiresAt: string } {
    const expiresAt = this.insertSession(userId, sessionHash, nowIso(), remember);
    this.insertAudit(userId, 'login', 'session', userId, {});
    return { expiresAt };
  }

  /** The one owner account, or null before bootstrap. */
  ownerUserId(): string | null {
    return this.one<{ id: string }>('SELECT id FROM users WHERE is_owner = 1 LIMIT 1')?.id ?? null;
  }

  /** An owner session for someone who proved they can read the data folder. No key is recorded. */
  createLocalSession(userId: string, sessionHash: string): { expiresAt: string } {
    const expiresAt = this.insertSession(userId, sessionHash, nowIso());
    this.insertAudit(userId, 'local-sign-in', 'session', userId, {});
    return { expiresAt };
  }

  recordLocalSignInFailure(): void {
    this.insertAudit(null, 'local-sign-in-failed', 'session', null, {});
  }

  revokeToken(tokenHash: string, actorId: string | null): boolean {
    const session = this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(nowIso(), tokenHash);
    const device = this.db
      .prepare(
        'UPDATE device_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
      )
      .run(nowIso(), tokenHash);
    const guest = this.db
      .prepare('UPDATE guest_grants SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(nowIso(), tokenHash);
    const revoked = Number(session.changes) + Number(device.changes) + Number(guest.changes) > 0;
    if (revoked) this.insertAudit(actorId, 'revoke-token', 'token', null, {});
    return revoked;
  }

  authenticate(tokenHash: string): Actor | null {
    const now = nowIso();
    const session = this.one<{
      user_id: string;
      username: string;
      is_owner: number;
      expires_at: string;
    }>(
      `SELECT s.user_id, u.username, u.is_owner, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL`,
      tokenHash,
    );
    if (session) {
      if (session.expires_at <= now) return null;
      return {
        kind: 'user',
        userId: session.user_id,
        username: session.username,
        isOwner: session.is_owner === 1,
        tokenKind: 'session',
        deviceId: null,
        scopes: ['read', 'write', 'admin'],
      };
    }
    const device = this.one<{
      id: string;
      user_id: string;
      username: string;
      is_owner: number;
      scopes_json: string;
      expires_at: string | null;
    }>(
      `SELECT d.id, d.user_id, u.username, u.is_owner, d.scopes_json, d.expires_at
       FROM device_tokens d JOIN users u ON u.id = d.user_id
       WHERE d.token_hash = ? AND d.revoked_at IS NULL`,
      tokenHash,
    );
    if (device) {
      if (device.expires_at && device.expires_at <= now) return null;
      // Exclude only the rows directly touched by this timestamp update. Trigger
      // effects, ACL changes and other connections still invalidate indexed listings.
      const usage = this.db
        .prepare(
          'UPDATE device_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
        )
        .run(now, device.id, new Date(Date.now() - 60_000).toISOString());
      this.deviceUsageWrites += Number(usage.changes);
      return {
        kind: 'user',
        userId: device.user_id,
        username: device.username,
        isOwner: device.is_owner === 1,
        tokenKind: 'device',
        deviceId: device.id,
        scopes: parsePermissions(device.scopes_json),
      };
    }
    const guest = this.one<{
      id: string;
      library_id: string;
      item_id: string | null;
      capabilities_json: string;
      expires_at: string;
    }>(
      `SELECT id, library_id, item_id, capabilities_json, expires_at
       FROM guest_grants WHERE token_hash = ? AND revoked_at IS NULL`,
      tokenHash,
    );
    if (!guest || guest.expires_at <= now) return null;
    return {
      kind: 'guest',
      grantId: guest.id,
      libraryId: guest.library_id,
      itemId: guest.item_id,
      capabilities: parseCapabilities(guest.capabilities_json),
    };
  }

  createUser(input: { username: string; passwordHash: string; actorId: string }): {
    id: string;
    username: string;
    isOwner: boolean;
    createdAt: string;
  } {
    const createdAt = nowIso();
    const id = randomUUID();
    this.db
      .prepare(
        'INSERT INTO users (id, username, password_hash, is_owner, created_at) VALUES (?, ?, ?, 0, ?)',
      )
      .run(id, input.username, input.passwordHash, createdAt);
    this.insertAudit(input.actorId, 'create-user', 'user', id, { username: input.username });
    return { id, username: input.username, isOwner: false, createdAt };
  }

  createLibrary(ownerId: string, name: string, deviceId: string | null = null): LibraryRecord {
    const createdAt = nowIso();
    const id = randomUUID();
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO libraries (id, name, owner_id, revision, created_at) VALUES (?, ?, ?, 1, ?)',
        )
        .run(id, name, ownerId, createdAt);
      this.db
        .prepare(
          'INSERT INTO memberships (library_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(id, ownerId, 'owner', createdAt);
      this.insertChange('library', id, 'upsert', id, null, false, createdAt, deviceId);
      this.insertAudit(ownerId, 'create-library', 'library', id, { name });
    });
    return { id, name, ownerId, revision: 1, createdAt };
  }

  /** False when the game is not one this account can list. */
  recordPlay(
    actor: Actor,
    target: { entityType: 'item' | 'source'; id: string },
    playedAt = new Date().toISOString(),
    facts: PlayFacts = {},
  ): boolean {
    return this.transaction(() => recordPlay(this.db, actor, target, playedAt, facts));
  }

  importCloudGamePreferences(
    userId: string,
    target: { entityType: 'item' | 'source'; id: string },
    favorite?: boolean,
    rating?: number,
  ): void {
    this.db
      .prepare(`INSERT INTO cloud_game_preferences (user_id,entity_type,entity_id,favorite,rating)
      VALUES (?,?,?,?,?) ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET
      favorite=COALESCE(excluded.favorite,cloud_game_preferences.favorite),
      rating=COALESCE(excluded.rating,cloud_game_preferences.rating)`)
      .run(
        userId,
        target.entityType,
        target.id,
        favorite === undefined ? null : Number(favorite),
        rating ?? null,
      );
  }

  /** Keep synchronous SQLite scans off the HTTP thread. In-memory catalogs have no second connection. */
  async readBrowse(input: BrowseSelection) {
    const filename = this.db.location();
    return filename ? this.browseReader.read(filename, input) : this.browseLibrary(input);
  }

  browseLibrary(input: BrowseSelection): {
    items: PlayedRecord[];
    next: BrowsePosition | null;
    systemCounts: { systemId: string; count: number }[];
  } {
    // Browsing only reads, so it holds no write lock: a snapshot rebuilt on each revalidation
    // would otherwise keep scans and uploads waiting. One read transaction still gives every
    // query here the same view of the library.
    return this.readTransaction(() => {
      const keys = browseKeys(this.db, input);
      const more = !input.played && !input.all && keys.length > input.limit;
      const selected = input.all ? keys : keys.slice(0, input.limit);
      // Hydrate only selected rows in set queries, including for ordinary pages.
      const bulk = this.browseRows(selected);
      const downloads = input.includeRomDownload
        ? browseRomDownloads(
            this.db,
            input,
            selected.filter((key) => key.entity_type === 'item').map((key) => key.id),
          )
        : undefined;
      const user = input.actor.kind === 'user' ? input.actor.userId : null;
      const games = input.category === 'games' && user !== null;
      const preferences = new Map<string, { favorite: number | null; rating: number | null }>();
      if (games && selected.length > 0)
        for (const row of this.db
          .prepare(`SELECT entity_type, entity_id, favorite, rating FROM cloud_game_preferences
            WHERE user_id = ? AND entity_id IN (SELECT value FROM json_each(?))`)
          .all(user, JSON.stringify(selected.map((key) => key.id))) as Array<{
          entity_type: string;
          entity_id: string;
          favorite: number | null;
          rating: number | null;
        }>)
          preferences.set(`${row.entity_type}:${row.entity_id}`, row);
      // A page of played games carries its history already. A snapshot carries this account's
      // history on every row, so a play changes its version like any other change.
      const plays = games && input.all && !input.played ? browsePlays(this.db, user) : null;
      const items: PlayedRecord[] = selected.map((key) => {
        const preference = preferences.get(`${key.entity_type}:${key.id}`);
        const personal = {
          ...(typeof preference?.favorite === 'number'
            ? { isFavorite: Boolean(preference.favorite) }
            : {}),
          ...(typeof preference?.rating === 'number' && preference.rating >= 0
            ? { rating: preference.rating }
            : {}),
        };
        const history = key.played_at ? key : plays?.get(`${key.entity_type}:${key.id}`);
        const played = history?.played_at
          ? {
              playedAt: history.played_at,
              ...(typeof history.play_count === 'number' ? { playCount: history.play_count } : {}),
              ...(typeof history.seconds_played === 'number'
                ? { secondsPlayed: history.seconds_played }
                : {}),
            }
          : {};
        if (key.entity_type === 'item') {
          const item = bulk.items.get(key.id);
          if (!item) throw new DomainError('not-found', 404, 'Item not found');
          return {
            entityType: 'item',
            item,
            previewAsset: key.preview_id ? (bulk.assets.get(key.preview_id) ?? null) : null,
            ...(downloads ? { romDownload: downloads.get(item.id) } : {}),
            ...personal,
            ...played,
          };
        }
        if (key.entity_type === 'source') {
          const source = bulk.sources.get(key.id);
          if (!source) throw new DomainError('not-found', 404, 'Source not found');
          return { entityType: 'source', source, ...personal, ...played };
        }
        const asset = bulk.assets.get(key.id);
        if (!asset) throw new DomainError('not-found', 404, 'Asset not found');
        const item = bulk.items.get(asset.itemId);
        if (!item) throw new DomainError('not-found', 404, 'Item not found');
        return { entityType: 'asset', asset, item };
      });
      const last = selected.at(-1);
      return {
        items,
        systemCounts: browseSystemCounts(this.db, input, items),
        next: more && last ? { entityType: last.entity_type, id: last.id } : null,
      };
    });
  }

  /** The records behind many browse keys at once, with the games that listed files belong to. */
  private browseRows(keys: { entity_type: string; id: string; preview_id: string | null }[]) {
    const ids = (type: string) =>
      keys.filter((key) => key.entity_type === type).map((key) => key.id);
    const sources = new Map<string, SourceFileRecord>();
    for (const row of this.db
      .prepare(`SELECT s.*, r.library_id, ${sourceMatchColumns}
        FROM live_source_files s JOIN content_roots r ON r.id = s.root_id
        WHERE s.id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(ids('source'))) as unknown as SourceRow[])
      sources.set(row.id, mapSource(row));
    const assets = new Map<string, AssetRecord>();
    for (const row of this.db
      .prepare(
        'SELECT * FROM assets WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))',
      )
      .all(
        JSON.stringify(
          ids('asset').concat(keys.flatMap((key) => (key.preview_id ? [key.preview_id] : []))),
        ),
      ) as unknown as AssetRow[])
      assets.set(row.id, mapAsset(row));
    // Listed games, and the game each listed file (asset) belongs to.
    const itemIds = new Set(ids('item'));
    for (const id of ids('asset')) {
      const asset = assets.get(id);
      if (asset) itemIds.add(asset.itemId);
    }
    const items = new Map<string, ItemRecord>();
    for (const row of this.db
      .prepare('SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify([...itemIds])) as unknown as ItemRow[])
      items.set(row.id, mapItem(row));
    return { sources, items, assets };
  }

  /** One account's grants on many items at once; an item with none maps to an empty list. */
  itemPermissionsFor(userId: string, itemIds: readonly string[]): Map<string, ItemPermission[]> {
    const permissions = new Map<string, ItemPermission[]>(itemIds.map((id) => [id, []]));
    if (itemIds.length === 0) return permissions;
    for (const row of this.db
      .prepare(
        'SELECT item_id, permission FROM item_acl WHERE user_id = ? AND item_id IN (SELECT value FROM json_each(?))',
      )
      .all(userId, JSON.stringify([...new Set(itemIds)])) as Array<{
      item_id: string;
      permission: ItemPermission;
    }>)
      permissions.get(row.item_id)?.push(row.permission);
    return permissions;
  }

  listContentRootSummaries(filter: RootSummaryFilter): ContentRootSummaryRecord[] {
    // These are management summaries containing server paths, never public browse DTOs.
    if (
      filter.actor.kind !== 'user' ||
      !filter.actor.isOwner ||
      !filter.actor.scopes.includes('read')
    )
      return [];
    const where =
      filter.libraryId === undefined
        ? ''
        : filter.libraryId === null
          ? 'AND r.library_id IS NULL'
          : 'AND r.library_id = ?';
    const rows = this.db
      .prepare(`SELECT r.*, (SELECT COUNT(*) FROM live_source_files s WHERE s.root_id = r.id) AS indexed_file_count
      FROM content_roots r WHERE (r.library_id IS NULL OR EXISTS (SELECT 1 FROM libraries l WHERE l.id = r.library_id AND l.deleted_at IS NULL)) ${where}
      ORDER BY r.created_at, r.id`)
      .all(...(typeof filter.libraryId === 'string' ? [filter.libraryId] : [])) as Array<
      ContentRootRow & {
        indexed_file_count: number;
        last_checked_at: string | null;
        availability: ContentRootSummaryRecord['availability'];
        medium: string | null;
        scan_state: ContentRootSummaryRecord['scanState'];
        last_scan_started_at: string | null;
        last_scan_completed_at: string | null;
        scan_error: string | null;
      }
    >;
    return rows.map((row) => ({
      ...mapContentRoot(row),
      indexedFileCount: Number(row.indexed_file_count),
      lastCheckedAt: row.last_checked_at,
      availability: row.availability,
      medium: row.medium,
      scanState: row.scan_state,
      lastScanStartedAt: row.last_scan_started_at,
      lastScanCompletedAt: row.last_scan_completed_at,
      scanError: row.scan_error,
    }));
  }

  renameLibrary(input: {
    id: string;
    name: string;
    baseRevision: number;
    actorId: string;
    deviceId: string | null;
  }): LibraryRecord {
    return this.transaction(() => {
      const current = this.getLibrary(input.id);
      if (!current) throw new DomainError('not-found', 404, 'Library not found');
      const result = this.db
        .prepare(
          'UPDATE libraries SET name = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND deleted_at IS NULL',
        )
        .run(input.name, input.id, input.baseRevision);
      if (result.changes === 0)
        throw new DomainError('conflict', 409, 'Library revision does not match');
      this.insertChange(
        'library',
        input.id,
        'upsert',
        input.id,
        null,
        false,
        nowIso(),
        input.deviceId,
      );
      this.insertAudit(input.actorId, 'rename-library', 'library', input.id, { name: input.name });
      return { ...current, name: input.name, revision: current.revision + 1 };
    });
  }

  assignUnassignedRoot(input: {
    rootId: string;
    libraryId: string;
    actorId: string;
    deviceId: string | null;
  }): ContentRootRecord {
    return this.transaction(() => {
      if (!this.getLibrary(input.libraryId))
        throw new DomainError('not-found', 404, 'Library not found');
      const root = this.getContentRoot(input.rootId);
      if (!root) throw new DomainError('not-found', 404, 'Content root not found');
      if (root.libraryId === input.libraryId) return root;
      if (root.libraryId !== null)
        throw new DomainError('conflict', 409, 'That folder already belongs to a library');
      this.db
        .prepare('UPDATE content_roots SET library_id = ? WHERE id = ? AND library_id IS NULL')
        .run(input.libraryId, input.rootId);
      this.insertChange(
        'content-root',
        root.id,
        'upsert',
        input.libraryId,
        null,
        false,
        nowIso(),
        input.deviceId,
      );
      this.insertAudit(input.actorId, 'assign-content-root', 'content-root', root.id, {
        libraryId: input.libraryId,
      });
      return { ...root, libraryId: input.libraryId };
    });
  }

  contentRootMedium(rootId: string): string | null {
    return (
      this.one<{ medium: string | null }>('SELECT medium FROM content_roots WHERE id = ?', rootId)
        ?.medium ?? null
    );
  }

  recoverInterruptedRootScans(): number {
    return this.transaction(() => {
      const pending = this.db
        .prepare("SELECT id, library_id FROM content_roots WHERE scan_state = 'pending'")
        .all() as Array<{ id: string; library_id: string | null }>;
      const timestamp = nowIso();
      this.db
        .prepare(
          "UPDATE content_roots SET scan_state = 'failed', last_scan_completed_at = ?, scan_error = 'Scan interrupted. Retry scan.' WHERE scan_state = 'pending'",
        )
        .run(timestamp);
      for (const root of pending)
        this.insertChange(
          'content-root',
          root.id,
          'upsert',
          root.library_id,
          null,
          false,
          timestamp,
          null,
        );
      return pending.length;
    });
  }

  recordRootCheck(input: {
    rootId: string;
    availability: 'online' | 'offline';
    medium: string | null;
    checkedAt?: string;
  }): void {
    this.transaction(() => {
      const root = this.getContentRoot(input.rootId);
      if (!root) throw new DomainError('not-found', 404, 'Content root not found');
      const previous = this.one<{ availability: string; medium: string | null }>(
        'SELECT availability, medium FROM content_roots WHERE id = ?',
        input.rootId,
      );
      this.db
        .prepare(
          'UPDATE content_roots SET last_checked_at = ?, availability = ?, medium = ? WHERE id = ?',
        )
        .run(input.checkedAt ?? nowIso(), input.availability, input.medium, input.rootId);
      if (previous?.availability === input.availability && previous.medium === input.medium) return;
      this.insertChange(
        'content-root',
        root.id,
        'upsert',
        root.libraryId,
        null,
        false,
        nowIso(),
        null,
      );
    });
  }

  beginRootScan(rootId: string): void {
    this.transaction(() => {
      const root = this.getContentRoot(rootId);
      if (!root) throw new DomainError('not-found', 404, 'Content root not found');
      if (
        this.one<{ scan_state: string }>(
          'SELECT scan_state FROM content_roots WHERE id = ?',
          rootId,
        )?.scan_state === 'pending'
      )
        throw new DomainError('conflict', 409, 'A scan is already pending for that folder');
      this.db
        .prepare(
          "UPDATE content_roots SET scan_state = 'pending', last_scan_started_at = ?, last_scan_completed_at = NULL, scan_error = NULL WHERE id = ?",
        )
        .run(nowIso(), rootId);
      this.insertChange(
        'content-root',
        root.id,
        'upsert',
        root.libraryId,
        null,
        false,
        nowIso(),
        null,
      );
    });
  }

  finishRootScan(input: { rootId: string; succeeded: boolean }): void {
    this.transaction(() => {
      const root = this.getContentRoot(input.rootId);
      if (!root) throw new DomainError('not-found', 404, 'Content root not found');
      this.db
        .prepare(
          'UPDATE content_roots SET scan_state = ?, last_scan_completed_at = ?, scan_error = ? WHERE id = ?',
        )
        .run(
          input.succeeded ? 'completed' : 'failed',
          nowIso(),
          input.succeeded ? null : 'Scan failed. Retry scan.',
          input.rootId,
        );
      this.insertChange(
        'content-root',
        root.id,
        'upsert',
        root.libraryId,
        null,
        false,
        nowIso(),
        null,
      );
    });
  }

  listBrowseLibraries(actor: Actor): LibraryRecord[] {
    if (actor.kind === 'guest') {
      if (!actor.capabilities.includes('read')) return [];
      const library = this.getLibrary(actor.libraryId);
      return library ? [library] : [];
    }
    if (!actor.scopes.includes('read')) return [];
    if (actor.isOwner || actor.localTrust === true) return this.listLibraries(actor.userId, true);
    const rows = this.db
      .prepare(`SELECT l.* FROM libraries l WHERE l.deleted_at IS NULL AND (
      EXISTS (SELECT 1 FROM memberships m WHERE m.library_id = l.id AND m.user_id = ?)
      OR EXISTS (SELECT 1 FROM items i JOIN item_acl acl ON acl.item_id = i.id
        WHERE i.library_id = l.id AND i.deleted_at IS NULL AND acl.user_id = ? AND acl.permission = 'read'))
      ORDER BY l.created_at, l.id`)
      .all(actor.userId, actor.userId) as Array<{
      id: string;
      name: string;
      owner_id: string;
      revision: number;
      created_at: string;
    }>;
    return rows.map(mapLibrary);
  }

  listLibraries(userId: string, isOwner: boolean): LibraryRecord[] {
    const sql = isOwner
      ? 'SELECT id, name, owner_id, revision, created_at FROM libraries WHERE deleted_at IS NULL ORDER BY created_at'
      : `SELECT l.id, l.name, l.owner_id, l.revision, l.created_at
         FROM libraries l JOIN memberships m ON m.library_id = l.id
         WHERE m.user_id = ? AND l.deleted_at IS NULL ORDER BY l.created_at`;
    const rows = this.db.prepare(sql).all(...(isOwner ? [] : [userId])) as Array<{
      id: string;
      name: string;
      owner_id: string;
      revision: number;
      created_at: string;
    }>;
    return rows.map(mapLibrary);
  }

  getLibrary(id: string): LibraryRecord | null {
    const row = this.one<{
      id: string;
      name: string;
      owner_id: string;
      revision: number;
      created_at: string;
    }>(
      'SELECT id, name, owner_id, revision, created_at FROM libraries WHERE id = ? AND deleted_at IS NULL',
      id,
    );
    return row ? mapLibrary(row) : null;
  }

  createContentRoot(input: {
    path: string;
    label: string;
    libraryId: string | null;
    actorId: string;
    watch?: boolean;
    organize?: boolean;
  }): ContentRootRecord {
    const createdAt = nowIso();
    const id = randomUUID();
    this.transaction(() => {
      if (this.contentRootAt(input.path)) {
        throw new DomainError('conflict', 409, 'That folder is already registered');
      }
      this.db
        .prepare(
          'INSERT INTO content_roots (id, path, label, library_id, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(id, input.path, input.label, input.libraryId, createdAt);
      this.insertChange(
        'content-root',
        id,
        'upsert',
        input.libraryId,
        null,
        false,
        createdAt,
        null,
      );
      this.insertAudit(input.actorId, 'create-content-root', 'content-root', id, {
        path: input.path,
        label: input.label,
      });
      if (input.watch) this.setFolderWatchPolicy(id, input.actorId);
      if (input.organize) {
        this.writeSourceOrganizationPolicy({
          sourceRootId: id,
          targetRootId: id,
          libraryId: input.libraryId,
          sourceRootPath: input.path,
          targetRootPath: input.path,
          mode: 'move',
          enabledBy: input.actorId,
          enabledAt: createdAt,
        });
      }
    });
    return {
      id,
      path: input.path,
      label: input.label,
      libraryId: input.libraryId,
      createdAt,
    };
  }

  listContentRoots(): ContentRootRecord[] {
    const rows = this.db
      .prepare(
        'SELECT id, path, label, library_id, created_at FROM content_roots ORDER BY created_at',
      )
      .all() as ContentRootRow[];
    return rows.map(mapContentRoot);
  }

  getContentRoot(id: string): ContentRootRecord | null {
    const row = this.one<ContentRootRow>(
      'SELECT id, path, label, library_id, created_at FROM content_roots WHERE id = ?',
      id,
    );
    return row ? mapContentRoot(row) : null;
  }

  deleteContentRoot(id: string, actorId: string): void {
    this.transaction(() => {
      const existing = this.getContentRoot(id);
      if (!existing) throw new DomainError('not-found', 404, 'Content root not found');
      this.db.prepare('DELETE FROM content_roots WHERE id = ?').run(id);
      this.insertChange(
        'content-root',
        id,
        'delete',
        existing.libraryId,
        null,
        false,
        nowIso(),
        null,
      );
      this.insertAudit(actorId, 'delete-content-root', 'content-root', id, {
        path: existing.path,
      });
    });
  }

  createStorageLocation(input: {
    path: string;
    label: string;
    actorId: string;
  }): StorageLocationRecord {
    assertLocationLabel(input.label);
    const createdAt = nowIso();
    const id = randomUUID();
    this.transaction(() => {
      if (this.storageLocationAt(input.path)) {
        throw new DomainError('conflict', 409, 'That folder is already registered');
      }
      if (this.one('SELECT id FROM storage_locations WHERE label = ?', input.label)) {
        throw new DomainError('conflict', 409, 'That label is already used');
      }
      this.db
        .prepare('INSERT INTO storage_locations (id, label, path, created_at) VALUES (?, ?, ?, ?)')
        .run(id, input.label, input.path, createdAt);
      this.insertAudit(input.actorId, 'create-storage-location', 'storage-location', id, {
        path: input.path,
        label: input.label,
      });
    });
    return { id, path: input.path, label: input.label, createdAt };
  }

  listStorageLocations(): StorageLocationRecord[] {
    const rows = this.db
      .prepare('SELECT id, label, path, created_at FROM storage_locations ORDER BY created_at')
      .all() as StorageLocationRow[];
    return rows.map(mapStorageLocation);
  }

  getStorageLocation(id: string): StorageLocationRecord | null {
    const row = this.one<StorageLocationRow>(
      'SELECT id, label, path, created_at FROM storage_locations WHERE id = ?',
      id,
    );
    return row ? mapStorageLocation(row) : null;
  }

  /**
   * Where new bytes are written. Null means the data directory, which is always
   * present and is not itself a location row.
   */
  writeLocation(): StorageLocationRecord | null {
    const row = this.one<{ write_location_id: string | null }>(
      'SELECT write_location_id FROM server_state WHERE id = 1',
    );
    if (!row?.write_location_id) return null;
    return this.getStorageLocation(row.write_location_id);
  }

  setWriteLocation(locationId: string | null, actorId: string): void {
    this.transaction(() => {
      if (locationId !== null && !this.getStorageLocation(locationId)) {
        throw new DomainError('not-found', 404, 'Storage location not found');
      }
      const result = this.db
        .prepare('UPDATE server_state SET write_location_id = ? WHERE id = 1')
        .run(locationId);
      if (result.changes === 0) {
        throw new DomainError('uninitialized', 500, 'Server state is missing');
      }
      this.insertAudit(actorId, 'set-write-location', 'storage-location', locationId, {});
    });
  }

  deleteStorageLocation(id: string, actorId: string): void {
    this.transaction(() => {
      const existing = this.getStorageLocation(id);
      if (!existing) throw new DomainError('not-found', 404, 'Storage location not found');
      if (this.writeLocation()?.id === id) {
        throw new DomainError('conflict', 409, 'That location is where new bytes are written');
      }
      const referenced = this.one<{ n: number }>(
        'SELECT COUNT(*) AS n FROM blobs WHERE location_id = ?',
        id,
      );
      if (Number(referenced?.n ?? 0) > 0) {
        throw new DomainError('conflict', 409, 'That location still holds blobs');
      }
      this.db.prepare('DELETE FROM storage_locations WHERE id = ?').run(id);
      this.insertAudit(actorId, 'delete-storage-location', 'storage-location', id, {
        path: existing.path,
      });
    });
  }

  private storageLocationAt(path: string): StorageLocationRecord | null {
    const row = this.one<StorageLocationRow>(
      'SELECT id, label, path, created_at FROM storage_locations WHERE path = ?',
      path,
    );
    return row ? mapStorageLocation(row) : null;
  }

  /**
   * Replaces the names found in one folder. An offline volume keeps the rows
   * and marks them offline. Paths stay in this table; callers do not return them.
   */
  applyInspection(input: {
    rootId: string;
    actorId: string;
    online: boolean;
    files: SourceInspection[];
    /** Candidates whose old path was verified absent on an online root by the scanner. */
    verifiedMoveSourceIds?: readonly string[];
  }): number {
    const root = this.getContentRoot(input.rootId);
    if (!root) throw new DomainError('not-found', 404, 'Content root not found');
    if (!input.online) {
      this.markRootOffline(input.rootId);
      return this.liveSourceCount(input.rootId);
    }
    const scannedAt = nowIso();
    this.transaction(() => {
      const existing = this.sourceRows(input.rootId, undefined, true);
      const byPath = new Map(
        existing.filter((row) => !row.missing_at).map((row) => [row.relative_path, row]),
      );
      const paths = new Set(input.files.map((file) => file.relativePath));
      if (paths.size !== input.files.length)
        throw new DomainError('invalid-body', 400, 'Scanned paths must be unique');
      const oldPaths = new Set(byPath.keys());
      const byIdentity = new Map(
        existing
          .filter((row) => row.filesystem_identity)
          .map((row) => [row.filesystem_identity, row]),
      );
      const oldIdentities = identityCounts(existing.map((row) => row.filesystem_identity));
      const newIdentities = identityCounts(input.files.map((file) => file.filesystemIdentity));
      const verifiedIds = new Set(input.verifiedMoveSourceIds ?? []);
      const libraryRows = this.librarySourceRows(root.libraryId);
      const libraryIdentities = identityCounts(libraryRows.map((row) => row.filesystem_identity));
      const libraryByIdentity = new Map(libraryRows.map((row) => [row.filesystem_identity, row]));
      const seen = new Set<string>();
      const deleted = new Set<string>();
      // Delete replacements first so a new row cannot inherit another file's selections.
      for (const file of input.files) {
        assertInspection(file);
        const prior = byPath.get(file.relativePath);
        if (
          prior?.filesystem_identity &&
          file.filesystemIdentity &&
          prior.filesystem_identity !== file.filesystemIdentity &&
          !sameFileAfterRemount(prior, file)
        ) {
          this.deleteInspectedSource(prior, root.libraryId, scannedAt);
          byPath.delete(file.relativePath);
          deleted.add(prior.id);
        }
      }
      for (let file of input.files) {
        let prior = byPath.get(file.relativePath);
        if (
          !prior &&
          file.filesystemIdentity &&
          newIdentities.get(file.filesystemIdentity) === 1 &&
          oldIdentities.get(file.filesystemIdentity) === 1
        ) {
          // Both names must be absent from the opposite snapshot. Replacements and swaps
          // are deliberately conservative, even when an inode could suggest a move.
          const candidate = byIdentity.get(file.filesystemIdentity);
          if (
            candidate &&
            (!paths.has(candidate.original_relative_path ?? candidate.relative_path) ||
              (candidate.missing_at !== null &&
                candidate.original_relative_path === file.relativePath)) &&
            !oldPaths.has(file.relativePath) &&
            candidate.size === file.size &&
            candidate.mtime_ms !== null &&
            candidate.mtime_ms === file.mtimeMs
          )
            prior = candidate;
        }
        if (
          !prior &&
          file.filesystemIdentity &&
          newIdentities.get(file.filesystemIdentity) === 1 &&
          libraryIdentities.get(file.filesystemIdentity) === 1 &&
          !oldPaths.has(file.relativePath)
        ) {
          const candidate = libraryByIdentity.get(file.filesystemIdentity);
          if (
            candidate &&
            candidate.root_id !== root.id &&
            verifiedIds.has(candidate.id) &&
            candidate.size === file.size &&
            candidate.mtime_ms !== null &&
            candidate.mtime_ms === file.mtimeMs
          )
            prior = candidate;
        }
        // A conversion keeps the source system even when the CHD extension is ambiguous.
        if (
          prior?.system_id &&
          !file.systemId &&
          /\.chd$/i.test(file.relativePath) &&
          file.filesystemIdentity &&
          prior.filesystem_identity === file.filesystemIdentity
        )
          file = { ...file, systemId: prior.system_id };
        const id = prior?.id ?? randomUUID();
        seen.add(id);
        const changed =
          !prior ||
          prior.root_id !== input.rootId ||
          prior.missing_at !== null ||
          prior.relative_path !== file.relativePath ||
          prior.display_name !== file.displayName ||
          prior.size !== file.size ||
          prior.blocks !== file.blocks ||
          prior.kind !== file.kind ||
          prior.system_id !== file.systemId ||
          prior.availability !== file.availability ||
          prior.group_anchor !== (file.groupAnchor ?? null) ||
          prior.group_members_json !== JSON.stringify(file.groupMembers ?? []) ||
          prior.group_error !== (file.groupError ?? null);
        if (!prior) this.insertInspectedSource(id, input.rootId, file, scannedAt);
        else if (
          changed ||
          prior.filesystem_identity !== (file.filesystemIdentity ?? null) ||
          prior.mtime_ms !== (file.mtimeMs ?? null)
        )
          this.updateInspectedSource(id, input.rootId, file, scannedAt);
        if (changed)
          this.insertChange(
            'source',
            id,
            'upsert',
            root.libraryId,
            null,
            sensitiveKind(file.kind),
            scannedAt,
            null,
          );
      }
      for (const prior of existing) {
        if (!seen.has(prior.id) && !deleted.has(prior.id))
          this.markInspectedSourceMissing(prior, root.libraryId, scannedAt);
      }
      this.insertAudit(input.actorId, 'scan-content-root', 'content-root', input.rootId, {
        count: String(input.files.length),
      });
    });
    return input.files.length;
  }

  private insertInspectedSource(
    id: string,
    rootId: string,
    file: SourceInspection,
    scannedAt: string,
  ): void {
    this.db
      .prepare(`INSERT INTO source_files
      (id,root_id,relative_path,display_name,size,blocks,kind,system_id,availability,scanned_at,
       group_anchor,group_members_json,group_error,filesystem_identity,mtime_ms,match_parent,match_stem,match_extension)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        id,
        rootId,
        file.relativePath,
        file.displayName,
        file.size,
        file.blocks,
        file.kind,
        file.systemId,
        file.availability,
        scannedAt,
        file.groupAnchor ?? null,
        JSON.stringify(file.groupMembers ?? []),
        file.groupError ?? null,
        file.filesystemIdentity ?? null,
        file.mtimeMs ?? null,
        companionDirectory(file.relativePath),
        companionStem(file.displayName),
        companionExtension(file.displayName),
      );
  }

  private updateInspectedSource(
    id: string,
    rootId: string,
    file: SourceInspection,
    scannedAt: string,
  ): void {
    this.db
      .prepare(`UPDATE source_files SET root_id=?, relative_path=?, display_name=?, size=?, blocks=?,
      kind=?,system_id=?,availability=?,scanned_at=?,group_anchor=?,group_members_json=?,group_error=?,
      filesystem_identity=?,mtime_ms=?,match_parent=?,match_stem=?,match_extension=?,missing_at=NULL,original_relative_path=NULL WHERE id=?`)
      .run(
        rootId,
        file.relativePath,
        file.displayName,
        file.size,
        file.blocks,
        file.kind,
        file.systemId,
        file.availability,
        scannedAt,
        file.groupAnchor ?? null,
        JSON.stringify(file.groupMembers ?? []),
        file.groupError ?? null,
        file.filesystemIdentity ?? null,
        file.mtimeMs ?? null,
        companionDirectory(file.relativePath),
        companionStem(file.displayName),
        companionExtension(file.displayName),
        id,
      );
  }

  /** Scanner-only retained facts, including rows hidden from public source reads. */
  inspectionMoveCandidates(rootId: string): {
    id: string;
    rootId: string;
    relativePath: string;
    filesystemIdentity: string | null;
    mtimeMs: number | null;
    size: number;
  }[] {
    const root = this.getContentRoot(rootId);
    if (!root) throw new DomainError('not-found', 404, 'Content root not found');
    return this.librarySourceRows(root.libraryId).map((row) => ({
      id: row.id,
      rootId: row.root_id,
      relativePath: row.original_relative_path ?? row.relative_path,
      filesystemIdentity: row.filesystem_identity,
      mtimeMs: row.mtime_ms,
      size: row.size,
    }));
  }

  private librarySourceRows(libraryId: string | null): SourceRow[] {
    return this.db
      .prepare(`SELECT s.*, r.library_id FROM source_files s
      JOIN content_roots r ON r.id=s.root_id WHERE r.library_id IS ?`)
      .all(libraryId) as SourceRow[];
  }

  private markInspectedSourceMissing(
    prior: SourceRow,
    libraryId: string | null,
    scannedAt: string,
  ): void {
    if (prior.missing_at) return;
    this.db
      .prepare(`UPDATE source_files SET missing_at=?,original_relative_path=relative_path,
      relative_path=? WHERE id=?`)
      .run(scannedAt, `.ecs-missing/${prior.id}`, prior.id);
    this.insertChange(
      'source',
      prior.id,
      'delete',
      libraryId,
      null,
      sensitiveKind(prior.kind),
      scannedAt,
      null,
    );
  }

  private deleteInspectedSource(
    prior: SourceRow,
    libraryId: string | null,
    scannedAt: string,
  ): void {
    this.db.prepare('DELETE FROM source_files WHERE id=?').run(prior.id);
    this.insertChange(
      'source',
      prior.id,
      'delete',
      libraryId,
      null,
      sensitiveKind(prior.kind),
      scannedAt,
      null,
    );
  }

  /** The organizer has already verified and completed the explicit filesystem operation. */
  relocateSource(input: {
    sourceId: string;
    targetRootId: string;
    actorId: string;
    file: SourceInspection;
  }): SourceFileRecord {
    return this.transferInspectedSource(input, false);
  }

  replaceSourceDisc(input: SourceTransferInput, retiredIds: readonly string[]): SourceFileRecord {
    return this.transaction(() => {
      const updated = this.writeTransferredSource(input, false);
      const at = nowIso();
      for (const id of retiredIds) {
        const prior = this.one<SourceRow>('SELECT * FROM source_files WHERE id=?', id);
        if (!prior || prior.id === updated.id || prior.root_id !== updated.rootId)
          throw new DomainError('conflict', 409, 'Disc group changed before conversion finished');
        this.markInspectedSourceMissing(prior, updated.libraryId, at);
      }
      return updated;
    });
  }

  cloneSource(input: {
    sourceId: string;
    targetRootId: string;
    actorId: string;
    file: SourceInspection;
    organizationCopy?: OrganizationCopyInput;
  }): SourceFileRecord {
    return this.transferInspectedSource(input, true);
  }

  private transferInspectedSource(input: SourceTransferInput, copy: boolean): SourceFileRecord {
    return this.transaction(() => this.writeTransferredSource(input, copy));
  }

  transferSourceGroup(inputs: SourceTransferInput[], copy: boolean): SourceFileRecord[] {
    return this.transaction(() => inputs.map((input) => this.writeTransferredSource(input, copy)));
  }

  private writeTransferredSource(input: SourceTransferInput, copy: boolean): SourceFileRecord {
    const source = this.getSource(input.sourceId);
    const target = this.getContentRoot(input.targetRootId);
    if (!source || !target)
      throw new DomainError('not-found', 404, 'Source or content root not found');
    if (target.libraryId !== source.libraryId)
      throw new DomainError('conflict', 409, 'Organization must stay in the same library');
    assertInspection(input.file);
    if (!input.file.filesystemIdentity || input.file.mtimeMs == null)
      throw new DomainError(
        'invalid-body',
        400,
        'Organization requires inspected filesystem identity',
      );
    const collision = this.one<{ id: string }>(
      'SELECT id FROM source_files WHERE root_id=? AND relative_path=?',
      input.targetRootId,
      input.file.relativePath,
    );
    if (collision && (copy || collision.id !== source.id))
      throw new DomainError('conflict', 409, 'Target path is already indexed');
    const id = copy ? randomUUID() : source.id;
    const at = nowIso();
    if (copy) {
      this.insertInspectedSource(id, target.id, input.file, at);
      this.db
        .prepare(`INSERT INTO source_match_state(source_id,revision)
        SELECT ?,revision FROM source_match_state WHERE source_id=?`)
        .run(id, source.id);
      this.db
        .prepare(`INSERT INTO source_match_selections(source_id,kind,artwork_role,selection_json,content,content_sha256)
        SELECT ?,kind,artwork_role,selection_json,content,content_sha256 FROM source_match_selections WHERE source_id=?`)
        .run(id, source.id);
      if (input.organizationCopy)
        this.setSourceOrganizationCopy(input.organizationCopy.sourceRootId, source.id, {
          copySourceId: id,
          originalIdentity: input.organizationCopy.originalIdentity,
          copyIdentity: input.file.filesystemIdentity,
          sha256: input.organizationCopy.sha256,
        });
    } else this.updateInspectedSource(id, target.id, input.file, at);
    this.insertChange(
      'source',
      id,
      'upsert',
      source.libraryId,
      null,
      sensitiveKind(input.file.kind),
      at,
      null,
    );
    this.insertAudit(input.actorId, copy ? 'copy-source' : 'move-source', 'source', id, {
      targetRootId: target.id,
    });
    const result = this.getSource(id);
    if (!result) throw new DomainError('not-found', 500, 'Organized source was not saved');
    return result;
  }

  listFolderWatchPolicies(): { rootId: string; rootPath: string; enabledBy: string }[] {
    return (
      this.db
        .prepare(
          `SELECT p.root_id AS rootId, p.root_path AS rootPath, p.enabled_by AS enabledBy
       FROM folder_watch_policies p JOIN content_roots r ON r.id=p.root_id
       WHERE r.path=p.root_path ORDER BY p.root_id`,
        )
        .all() as { rootId: string; rootPath: string; enabledBy: string }[]
    ).map((policy) => ({ ...policy }));
  }

  setFolderWatchPolicy(rootId: string, enabledBy: string): void {
    const root = this.getContentRoot(rootId);
    if (!root) throw new DomainError('not-found', 404, 'Folder not found');
    this.db
      .prepare(`INSERT INTO folder_watch_policies(root_id,root_path,enabled_by)
      VALUES(?,?,?) ON CONFLICT(root_id) DO UPDATE SET
      root_path=excluded.root_path,enabled_by=excluded.enabled_by`)
      .run(root.id, root.path, enabledBy);
  }

  clearFolderWatchPolicy(rootId: string): void {
    this.db.prepare('DELETE FROM folder_watch_policies WHERE root_id=?').run(rootId);
  }

  getSourceOrganizationPolicy(sourceRootId: string): SourceOrganizationPolicy | null {
    const policy = this.one<SourceOrganizationPolicy>(
      `SELECT source_root_id AS sourceRootId,
      library_id AS libraryId,target_root_id AS targetRootId,source_root_path AS sourceRootPath,
      target_root_path AS targetRootPath,mode,enabled_by AS enabledBy,enabled_at AS enabledAt
      FROM source_organization_policies WHERE source_root_id=?`,
      sourceRootId,
    );
    if (!policy) return null;
    const source = this.getContentRoot(policy.sourceRootId);
    const target = this.getContentRoot(policy.targetRootId);
    if (
      !source ||
      !target ||
      source.libraryId !== policy.libraryId ||
      target.libraryId !== policy.libraryId ||
      source.path !== policy.sourceRootPath ||
      target.path !== policy.targetRootPath
    )
      return null;
    return { ...policy };
  }

  setSourceOrganizationPolicy(policy: SourceOrganizationPolicy): void {
    this.transaction(() => this.writeSourceOrganizationPolicy(policy));
  }

  private writeSourceOrganizationPolicy(policy: SourceOrganizationPolicy): void {
    const source = this.getContentRoot(policy.sourceRootId);
    const target = this.getContentRoot(policy.targetRootId);
    if (
      !source ||
      !target ||
      source.libraryId !== policy.libraryId ||
      target.libraryId !== policy.libraryId ||
      source.path !== policy.sourceRootPath ||
      target.path !== policy.targetRootPath
    )
      throw new DomainError('conflict', 409, 'Organization policy folders changed');
    // Disabled policies keep ownership, but a new destination must not inherit
    // the previous destination's mapping when the policy row no longer exists.
    this.db
      .prepare(`DELETE FROM source_organization_copies WHERE source_root_id=?
        AND (? != 'copy' OR copy_source_id NOT IN (SELECT id FROM source_files WHERE root_id=?))`)
      .run(policy.sourceRootId, policy.mode, policy.targetRootId);
    this.db
      .prepare(`INSERT INTO source_organization_policies
        (source_root_id,library_id,target_root_id,source_root_path,target_root_path,mode,enabled_by,enabled_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(source_root_id) DO UPDATE SET
        library_id=excluded.library_id,target_root_id=excluded.target_root_id,source_root_path=excluded.source_root_path,
        target_root_path=excluded.target_root_path,mode=excluded.mode,enabled_by=excluded.enabled_by,enabled_at=excluded.enabled_at`)
      .run(
        policy.sourceRootId,
        policy.libraryId,
        policy.targetRootId,
        policy.sourceRootPath,
        policy.targetRootPath,
        policy.mode,
        policy.enabledBy,
        policy.enabledAt,
      );
    this.insertAudit(
      policy.enabledBy,
      'enable-source-organization',
      'content-root',
      policy.sourceRootId,
      { mode: policy.mode, targetRootId: policy.targetRootId },
    );
  }

  clearSourceOrganizationPolicy(sourceRootId: string): void {
    this.db
      .prepare('DELETE FROM source_organization_policies WHERE source_root_id=?')
      .run(sourceRootId);
  }

  getSourceOrganizationCopy(
    sourceRootId: string,
    originalSourceId: string,
  ): SourceOrganizationCopy | null {
    if (!this.getSourceOrganizationPolicy(sourceRootId)) return null;
    return (
      this.one<SourceOrganizationCopy>(
        `SELECT copy_source_id AS copySourceId,
      original_identity AS originalIdentity,copy_identity AS copyIdentity,sha256
      FROM source_organization_copies WHERE source_root_id=? AND original_source_id=?`,
        sourceRootId,
        originalSourceId,
      ) ?? null
    );
  }

  setSourceOrganizationCopy(
    sourceRootId: string,
    originalSourceId: string,
    copy: SourceOrganizationCopy,
  ): void {
    const policy = this.getSourceOrganizationPolicy(sourceRootId);
    const original = this.getSource(originalSourceId);
    const target = this.getSource(copy.copySourceId);
    if (
      policy?.mode !== 'copy' ||
      !original ||
      !target ||
      original.rootId !== sourceRootId ||
      target.rootId !== policy.targetRootId ||
      original.id === target.id ||
      original.libraryId !== policy.libraryId ||
      target.libraryId !== policy.libraryId
    )
      throw new DomainError('conflict', 409, 'Automatic copy ownership changed');
    if (!/^[a-f0-9]{64}$/.test(copy.sha256) || !copy.originalIdentity || !copy.copyIdentity)
      throw new DomainError(
        'invalid-body',
        400,
        'Automatic copy requires verified filesystem facts',
      );
    this.db
      .prepare(`INSERT INTO source_organization_copies
      (source_root_id,original_source_id,copy_source_id,original_identity,copy_identity,sha256)
      VALUES(?,?,?,?,?,?) ON CONFLICT(source_root_id,original_source_id) DO UPDATE SET
      copy_source_id=excluded.copy_source_id,original_identity=excluded.original_identity,
      copy_identity=excluded.copy_identity,sha256=excluded.sha256`)
      .run(
        sourceRootId,
        originalSourceId,
        copy.copySourceId,
        copy.originalIdentity,
        copy.copyIdentity,
        copy.sha256,
      );
  }

  /** The organizer verified ownership and both files before synchronizing their selections. */
  synchronizeSourceMatches(originalId: string, copyId: string): SourceMatchState {
    return this.transaction(() => this.writeSynchronizedSourceMatches(originalId, copyId));
  }

  synchronizeSourceGroupMatches(pairs: { originalId: string; copyId: string }[]): void {
    this.transaction(() => {
      for (const pair of pairs) this.writeSynchronizedSourceMatches(pair.originalId, pair.copyId);
    });
  }

  private writeSynchronizedSourceMatches(originalId: string, copyId: string): SourceMatchState {
    const original = this.getSource(originalId);
    const copy = this.getSource(copyId);
    if (!original || !copy || original.libraryId !== copy.libraryId || original.id === copy.id)
      throw new DomainError('conflict', 409, 'Source copies must stay in the same library');
    const current = sourceMatches(this.db, copyId);
    const differs =
      this.one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM (
      SELECT kind,artwork_role,selection_json,content FROM source_match_selections WHERE source_id=?
      EXCEPT SELECT kind,artwork_role,selection_json,content FROM source_match_selections WHERE source_id=?)`,
        originalId,
        copyId,
      )?.n ||
      this.one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM (
      SELECT kind,artwork_role,selection_json,content FROM source_match_selections WHERE source_id=?
      EXCEPT SELECT kind,artwork_role,selection_json,content FROM source_match_selections WHERE source_id=?)`,
        copyId,
        originalId,
      )?.n;
    if (!differs) return current;
    this.db.prepare('DELETE FROM source_match_selections WHERE source_id=?').run(copyId);
    this.db
      .prepare(`INSERT INTO source_match_selections(source_id,kind,artwork_role,selection_json,content,content_sha256)
      SELECT ?,kind,artwork_role,selection_json,content,content_sha256 FROM source_match_selections WHERE source_id=?`)
      .run(copyId, originalId);
    this.db
      .prepare(`INSERT INTO source_match_state(source_id,revision) VALUES(?,?)
      ON CONFLICT(source_id) DO UPDATE SET revision=excluded.revision`)
      .run(copyId, Math.max(current.revision + 1, sourceMatches(this.db, originalId).revision));
    this.insertChange(
      'source',
      copyId,
      'upsert',
      copy.libraryId,
      null,
      sensitiveKind(copy.kind),
      nowIso(),
      null,
    );
    return sourceMatches(this.db, copyId);
  }

  listSources(rootId: string, limit?: number): SourceFileRecord[] {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
      throw new Error('Invalid source row limit');
    return this.sourceRows(rootId, limit).map((row) => mapSource(row));
  }

  matchingFingerprint(
    sourceId: string,
    stamp: string,
  ): { md5: string; crc32: string; size: number } | null {
    return (
      this.one<{ md5: string; crc32: string; size: number }>(
        'SELECT md5,crc32,size FROM source_fingerprints WHERE source_id=? AND stamp=?',
        sourceId,
        stamp,
      ) ?? null
    );
  }
  saveMatchingFingerprint(
    sourceId: string,
    stamp: string,
    value: { md5: string; crc32: string; size: number },
  ): void {
    if (
      !/^[a-f0-9]{32}$/.test(value.md5) ||
      !/^[a-f0-9]{8}$/.test(value.crc32) ||
      !Number.isSafeInteger(value.size) ||
      value.size < 0 ||
      stamp.length > 1024
    )
      throw new Error('Invalid fingerprint');
    this.db
      .prepare(`INSERT INTO source_fingerprints(source_id,stamp,md5,crc32,size) VALUES(?,?,?,?,?)
      ON CONFLICT(source_id) DO UPDATE SET stamp=excluded.stamp,md5=excluded.md5,crc32=excluded.crc32,size=excluded.size`)
      .run(sourceId, stamp, value.md5, value.crc32, value.size);
  }

  /** Indexed sidecars only: never materialize a whole root for each matching lookup. */
  matchingCompanions(rootId: string, relativePath: string, checksum: boolean): SourceFileRecord[] {
    const selection = companionSelection(rootId, relativePath, checksum);
    const rows = this.db
      .prepare(`WITH candidates AS (${selection.sql})
      SELECT s.*,r.library_id,${sourceMatchColumns} FROM candidates c
      JOIN source_files s ON s.id=c.id JOIN content_roots r ON r.id=s.root_id ORDER BY s.relative_path`)
      .all(...selection.values) as SourceRow[];
    return rows.map(mapSource);
  }

  /** Internal scanner facts for verifying an organization preview against the indexed file. */
  sourceInspectionIdentity(sourceId: string): {
    filesystemIdentity: string | null;
    mtimeMs: number | null;
    size: number;
  } | null {
    const row = this.one<{
      filesystem_identity: string | null;
      mtime_ms: number | null;
      size: number;
    }>('SELECT filesystem_identity, mtime_ms, size FROM source_files WHERE id = ?', sourceId);
    return row
      ? { filesystemIdentity: row.filesystem_identity, mtimeMs: row.mtime_ms, size: row.size }
      : null;
  }

  getSource(id: string): SourceFileRecord | null {
    const row = this.one<SourceRow>(
      `SELECT s.*, r.library_id, ${sourceMatchColumns}
       FROM live_source_files s JOIN content_roots r ON r.id = s.root_id
       WHERE s.id = ?`,
      id,
    );
    return row ? mapSource(row) : null;
  }

  sourceMatches(sourceId: string): SourceMatchState {
    if (!this.getSource(sourceId)) throw new DomainError('not-found', 404, 'Source file not found');
    return sourceMatches(this.db, sourceId);
  }
  sourceLookupHints(sourceId: string): { title: string | null; systemId: string | null } {
    return (
      this.one<{ title: string | null; systemId: string | null }>(
        'SELECT title,system_id AS systemId FROM source_lookup_hints WHERE source_id=?',
        sourceId,
      ) ?? { title: null, systemId: null }
    );
  }

  setSourceLookupHints(
    sourceId: string,
    expectedRevision: number,
    hints: { title: string | null; systemId: string | null },
    actorId: string,
  ): boolean {
    return this.transaction(() => {
      const source = this.getSource(sourceId);
      if (!source) throw new DomainError('not-found', 404, 'Source file not found');
      const revision = sourceMatches(this.db, sourceId).revision;
      if (revision !== expectedRevision)
        throw new DomainError(
          'matching-conflict',
          409,
          'Game lookup information changed. Reload it and try again.',
        );
      const current = this.sourceLookupHints(sourceId);
      if (current.title === hints.title && current.systemId === hints.systemId) return false;
      if (hints.title || hints.systemId)
        this.db
          .prepare(`INSERT INTO source_lookup_hints(source_id,title,system_id) VALUES(?,?,?)
          ON CONFLICT(source_id) DO UPDATE SET title=excluded.title,system_id=excluded.system_id`)
          .run(sourceId, hints.title, hints.systemId);
      else this.db.prepare('DELETE FROM source_lookup_hints WHERE source_id=?').run(sourceId);
      this.db
        .prepare(`INSERT INTO source_match_state(source_id,revision) VALUES(?,?)
        ON CONFLICT(source_id) DO UPDATE SET revision=excluded.revision`)
        .run(sourceId, revision + 1);
      this.insertAudit(actorId, 'update-source-lookup-hints', 'source', sourceId, {});
      return true;
    });
  }

  saveSourceMatch(
    sourceId: string,
    expectedRevision: number,
    kind: string,
    match: SourceMatchRecord | null,
    content: Uint8Array | null,
    actorId: string,
    artworkRole?: string,
  ): SourceMatchState {
    return this.transaction(() => {
      const source = this.getSource(sourceId);
      if (!source) throw new DomainError('not-found', 404, 'Source file not found');
      const before = sourceMatches(this.db, sourceId).revision;
      const saved = writeSourceMatch(
        this.db,
        sourceId,
        expectedRevision,
        kind,
        match,
        content,
        artworkRole,
      );
      if (saved.revision !== before) {
        if (
          kind === 'artwork' &&
          (match
            ? (match.artworkRole ?? match.metadata.artworkRole ?? 'front')
            : (artworkRole ?? 'front')) === 'front'
        )
          this.db
            .prepare(
              "DELETE FROM workflow_artifact_refs WHERE reference_kind='selected' AND reference_id=?",
            )
            .run(`source:${sourceId}:front`);
        this.insertChange(
          'source',
          sourceId,
          'upsert',
          source.libraryId,
          null,
          sensitiveKind(source.kind),
          nowIso(),
          null,
        );
        this.insertAudit(
          actorId,
          match ? 'select-source-match' : 'clear-source-match',
          'source',
          sourceId,
          { kind },
        );
      }
      return saved;
    });
  }
  sourceMatchContent(
    sourceId: string,
    kind: string,
    artworkRole: SourceArtworkRole = 'front',
  ): Uint8Array | null {
    return sourceMatchContent(this.db, sourceId, kind, artworkRole);
  }

  sourceMatchContentDigest(
    sourceId: string,
    kind: string,
    artworkRole: SourceArtworkRole = 'front',
  ): string | null {
    return sourceMatchContentDigest(this.db, sourceId, kind, artworkRole);
  }

  matchingIdentification(sourceId: string, stamp: string): unknown | null {
    return matchingIdentification(this.db, sourceId, stamp);
  }

  saveMatchingIdentification(sourceId: string, stamp: string, facts: unknown): void {
    saveMatchingIdentification(this.db, sourceId, stamp, facts);
  }

  sourceGroup(id: string): SourceFileRecord[] {
    const source = this.getSource(id);
    if (!source) throw new DomainError('not-found', 404, 'Source file not found');
    return this.sourceGroupsFor([source]).get(source.id) ?? [source];
  }

  /** Each file's disc set as sourceGroup reads it, for many files in one query. */
  sourceGroupsFor(sources: readonly SourceFileRecord[]): Map<string, SourceFileRecord[]> {
    const key = (rootId: string, path: string) => `${rootId}\0${path}`;
    const wanted = new Map<string, [string, string]>();
    for (const source of sources)
      for (const path of source.groupMembers ?? [])
        wanted.set(key(source.rootId, path), [source.rootId, path]);
    const members = new Map<string, SourceFileRecord>();
    if (wanted.size > 0)
      for (const row of this.db
        .prepare(
          `SELECT s.*,r.library_id FROM json_each(?) j
           JOIN live_source_files s ON s.root_id=json_extract(j.value,'$[0]')
             AND s.relative_path=json_extract(j.value,'$[1]')
           JOIN content_roots r ON r.id=s.root_id`,
        )
        .all(JSON.stringify([...wanted.values()])) as unknown as SourceRow[])
        members.set(key(row.root_id, row.relative_path), mapSource(row));
    return new Map(
      sources.map((source) => [
        source.id,
        source.groupMembers?.length
          ? source.groupMembers.flatMap((path) => {
              const member = members.get(key(source.rootId, path));
              return member ? [member] : [];
            })
          : [source],
      ]),
    );
  }

  markRootOffline(rootId: string): void {
    const root = this.getContentRoot(rootId);
    if (!root) throw new DomainError('not-found', 404, 'Content root not found');
    // Only the files still reachable, through their own index: an unplugged drive is
    // rechecked often, and reading every record of a large folder stalls the server.
    const rows = this.db
      .prepare(
        `SELECT id, kind FROM source_files
         WHERE root_id = ? AND missing_at IS NULL AND availability != 'offline'`,
      )
      .all(rootId) as Pick<SourceRow, 'id' | 'kind'>[];
    if (rows.length === 0) return;
    const scannedAt = nowIso();
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE source_files SET availability = 'offline', scanned_at = ?
           WHERE root_id = ? AND missing_at IS NULL AND availability != 'offline'`,
        )
        .run(scannedAt, rootId);
      for (const row of rows) {
        this.insertChange(
          'source',
          row.id,
          'upsert',
          root.libraryId,
          null,
          sensitiveKind(row.kind),
          scannedAt,
          null,
        );
      }
    });
  }

  updateSourcePresence(
    id: string,
    presence: { availability: SourceAvailability; size: number; blocks: number },
  ): void {
    const current = this.getSource(id);
    if (!current) throw new DomainError('not-found', 404, 'Source file not found');
    if (
      current.availability === presence.availability &&
      current.size === presence.size &&
      current.blocks === presence.blocks
    ) {
      return;
    }
    const scannedAt = nowIso();
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE source_files
           SET availability = ?, size = ?, blocks = ?, scanned_at = ?
           WHERE id = ?`,
        )
        .run(presence.availability, presence.size, presence.blocks, scannedAt, id);
      const root = this.getContentRoot(current.rootId);
      this.insertChange(
        'source',
        id,
        'upsert',
        root?.libraryId ?? current.libraryId,
        null,
        sensitiveKind(current.kind),
        scannedAt,
        null,
      );
    });
  }

  private liveSourceCount(rootId: string): number {
    return (
      this.one<{ n: number }>(
        'SELECT count(*) AS n FROM source_files WHERE root_id = ? AND missing_at IS NULL',
        rootId,
      )?.n ?? 0
    );
  }

  private sourceRows(rootId: string, limit?: number, includeMissing = false): SourceRow[] {
    return this.db
      .prepare(
        `SELECT s.*, r.library_id, ${sourceMatchColumns}
         FROM source_files s JOIN content_roots r ON r.id = s.root_id
         WHERE s.root_id = ? ${includeMissing ? '' : 'AND s.missing_at IS NULL'}
         ORDER BY s.relative_path LIMIT ?`,
      )
      .all(rootId, limit ?? -1) as SourceRow[];
  }

  private contentRootAt(path: string): ContentRootRecord | null {
    const row = this.one<ContentRootRow>(
      'SELECT id, path, label, library_id, created_at FROM content_roots WHERE path = ?',
      path,
    );
    return row ? mapContentRoot(row) : null;
  }

  setMember(libraryId: string, userId: string, role: LibraryRole, actorId: string): void {
    const createdAt = nowIso();
    this.db
      .prepare('DELETE FROM memberships WHERE library_id = ? AND user_id = ?')
      .run(libraryId, userId);
    this.db
      .prepare(
        'INSERT INTO memberships (library_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(libraryId, userId, role, createdAt);
    this.insertAudit(actorId, 'set-member', 'membership', userId, { libraryId, role });
  }

  removeMember(libraryId: string, userId: string, actorId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM memberships WHERE library_id = ? AND user_id = ?')
      .run(libraryId, userId);
    if (result.changes === 0) return false;
    this.insertAudit(actorId, 'remove-member', 'membership', userId, { libraryId });
    return true;
  }

  listLibraryMembers(libraryId: string): Array<{ userId: string; role: LibraryRole }> {
    return this.db
      .prepare(
        'SELECT user_id AS userId,role FROM memberships WHERE library_id = ? ORDER BY user_id',
      )
      .all(libraryId) as unknown as Array<{ userId: string; role: LibraryRole }>;
  }

  membership(userId: string, libraryId: string): LibraryRole | null {
    const row = this.one<{ role: LibraryRole }>(
      'SELECT role FROM memberships WHERE user_id = ? AND library_id = ?',
      userId,
      libraryId,
    );
    return row?.role ?? null;
  }

  itemPermissions(userId: string, itemId: string): ItemPermission[] {
    const rows = this.db
      .prepare('SELECT permission FROM item_acl WHERE user_id = ? AND item_id = ?')
      .all(userId, itemId) as Array<{ permission: ItemPermission }>;
    return rows.map((row) => row.permission);
  }

  setItemPermission(
    itemId: string,
    userId: string,
    permission: ItemPermission,
    actorId: string,
  ): void {
    this.db.prepare('DELETE FROM item_acl WHERE item_id = ? AND user_id = ?').run(itemId, userId);
    this.db
      .prepare(
        'INSERT INTO item_acl (item_id, user_id, permission, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(itemId, userId, permission, nowIso());
    this.insertAudit(actorId, 'set-item-access', 'item', itemId, { userId, permission });
  }

  removeItemPermission(itemId: string, userId: string, actorId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM item_acl WHERE item_id = ? AND user_id = ?')
      .run(itemId, userId);
    if (result.changes === 0) return false;
    this.insertAudit(actorId, 'remove-item-access', 'item', itemId, { userId });
    return true;
  }

  createItem(input: {
    libraryId: string;
    systemIdentifier: string;
    title: string;
    md5: string | null;
    crc: string | null;
    actorId: string;
    sourceId?: string;
    deviceId?: string | null;
  }): ItemRecord {
    const timestamp = nowIso();
    const id = randomUUID();
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO items (
            id, library_id, system_identifier, title, md5, crc, revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          id,
          input.libraryId,
          input.systemIdentifier,
          input.title,
          input.md5,
          input.crc,
          timestamp,
          timestamp,
        );
      this.insertChange(
        'item',
        id,
        'upsert',
        input.libraryId,
        id,
        false,
        timestamp,
        input.deviceId ?? null,
      );
      if (input.sourceId)
        this.db
          .prepare(`INSERT INTO game_source_copies(source_id, item_id) VALUES (?, ?)
            ON CONFLICT(source_id) DO UPDATE SET item_id = excluded.item_id`)
          .run(input.sourceId, id);
      this.insertAudit(input.actorId, 'create-item', 'item', id, { title: input.title });
    });
    return {
      id,
      libraryId: input.libraryId,
      systemIdentifier: input.systemIdentifier,
      title: input.title,
      md5: input.md5,
      crc: input.crc,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  }

  getItem(id: string): ItemRecord | null {
    const row = this.itemRow(id);
    return row ? mapItem(row) : null;
  }

  updateItem(input: {
    id: string;
    baseRevision: number;
    deviceId?: string | null;
    title?: string;
    md5?: string | null;
    crc?: string | null;
    actorId: string;
  }): ItemRecord {
    return this.transaction(() => {
      const current = this.itemRow(input.id);
      if (!current || current.deleted_at) throw new DomainError('not-found', 404, 'Item not found');
      const title = input.title ?? current.title;
      const md5 = input.md5 === undefined ? current.md5 : input.md5;
      const crc = input.crc === undefined ? current.crc : input.crc;
      const timestamp = nowIso();
      const result = this.db
        .prepare(
          `UPDATE items SET title = ?, md5 = ?, crc = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
        )
        .run(title, md5, crc, timestamp, input.id, input.baseRevision);
      if (result.changes === 0) {
        throw new DomainError('conflict', 409, 'Item revision does not match');
      }
      this.insertChange(
        'item',
        input.id,
        'upsert',
        current.library_id,
        input.id,
        false,
        timestamp,
        input.deviceId ?? null,
      );
      this.insertAudit(input.actorId, 'update-item', 'item', input.id, {});
      const updated = this.itemRow(input.id);
      if (!updated) throw new DomainError('not-found', 404, 'Item not found');
      return mapItem(updated);
    });
  }

  deleteItem(id: string, actorId: string, deviceId: string | null = null): boolean {
    return this.transaction(() => {
      const current = this.itemRow(id);
      if (!current || current.deleted_at) return false;
      // A file deleted on its own a moment ago must not share this timestamp,
      // or restoring the game would bring it back too.
      const latest = this.one<{ at: string | null }>(
        'SELECT MAX(deleted_at) AS at FROM assets WHERE item_id = ?',
        id,
      )?.at;
      const clock = nowIso();
      const timestamp =
        latest && latest >= clock ? new Date(Date.parse(latest) + 1).toISOString() : clock;
      this.db
        .prepare(
          `UPDATE items SET deleted_at = ?, deleted_by = ?, purge_after = ?,
             revision = revision + 1, updated_at = ? WHERE id = ?`,
        )
        .run(timestamp, actorId, purgeDate(timestamp), timestamp, id);
      // The files take the game's own timestamp. Restoring the game brings back
      // exactly the rows that carry it.
      this.db
        .prepare(
          `UPDATE assets SET deleted_at = ?, deleted_by = ?, purge_after = ?, updated_at = ?
             WHERE item_id = ? AND deleted_at IS NULL`,
        )
        .run(timestamp, actorId, purgeDate(timestamp), timestamp, id);
      this.insertChange('item', id, 'delete', current.library_id, id, false, timestamp, deviceId);
      this.insertAudit(actorId, 'delete-item', 'item', id, {});
      return true;
    });
  }

  listItems(input: {
    libraryId: string;
    afterId: string | null;
    limit: number;
    itemId: string | null;
    readableByUserId?: string;
  }): { items: ItemRecord[]; nextCursor: string | null } {
    const params: SQLInputValue[] = [input.libraryId];
    let sql = 'SELECT * FROM items WHERE library_id = ? AND deleted_at IS NULL';
    if (input.readableByUserId) {
      sql += ` AND EXISTS (SELECT 1 FROM item_acl a
        WHERE a.item_id = items.id AND a.user_id = ? AND a.permission = 'read')`;
      params.push(input.readableByUserId);
    }
    if (input.itemId) {
      sql += ' AND id = ?';
      params.push(input.itemId);
    }
    if (input.afterId) {
      sql += ' AND id > ?';
      params.push(input.afterId);
    }
    sql += ' ORDER BY id LIMIT ?';
    params.push(input.limit);
    const rows = this.db.prepare(sql).all(...params) as unknown as ItemRow[];
    const items = rows.map(mapItem);
    const last = items.at(-1);
    return { items, nextCursor: items.length === input.limit && last ? last.id : null };
  }

  librarySize(libraryId: string): number {
    const row = this.one<{ total: number }>(
      `SELECT COALESCE(SUM(a.size), 0) AS total
       FROM assets a JOIN items i ON i.id = a.item_id
       WHERE i.library_id = ? AND a.deleted_at IS NULL AND i.deleted_at IS NULL`,
      libraryId,
    );
    return Number(row?.total ?? 0);
  }

  createUpload(input: {
    userId: string | null;
    guestGrantId: string | null;
    libraryId: string;
  }): UploadRecord {
    const timestamp = nowIso();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO uploads (
          id, user_id, guest_grant_id, library_id, received, state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, 'open', ?, ?)`,
      )
      .run(id, input.userId, input.guestGrantId, input.libraryId, timestamp, timestamp);
    return {
      id,
      userId: input.userId,
      guestGrantId: input.guestGrantId,
      libraryId: input.libraryId,
      received: 0,
      state: 'open',
      assetId: null,
    };
  }

  getUpload(id: string): UploadRecord | null {
    const row = this.one<{
      id: string;
      user_id: string | null;
      guest_grant_id: string | null;
      library_id: string | null;
      received: number;
      state: string;
      asset_id: string | null;
    }>(
      'SELECT id, user_id, guest_grant_id, library_id, received, state, asset_id FROM uploads WHERE id = ?',
      id,
    );
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      guestGrantId: row.guest_grant_id,
      libraryId: row.library_id,
      received: Number(row.received),
      state: row.state,
      assetId: row.asset_id,
    };
  }

  setUploadReceived(id: string, received: number): void {
    const result = this.db
      .prepare(`UPDATE uploads SET received = ?, updated_at = ? WHERE id = ? AND state = 'open'`)
      .run(received, nowIso(), id);
    if (result.changes === 0) throw new DomainError('upload-closed', 409, 'Upload is not open');
  }

  completeUpload(input: {
    uploadId: string;
    itemId: string;
    kind: AssetKind;
    displayName: string;
    relativePath: string;
    baseRevision: number;
    sha256: string;
    size: number;
    md5: string;
    crc: string;
    shareable: boolean;
    actorId: string | null;
    deviceId?: string | null;
    locationId: string | null;
  }): AssetRecord {
    return this.transaction(() => {
      const upload = this.getUpload(input.uploadId);
      if (!upload) throw new DomainError('not-found', 404, 'Upload not found');
      if (upload.state === 'completed' && upload.assetId) {
        const existing = this.getAsset(upload.assetId);
        if (!existing) throw new DomainError('not-found', 404, 'Asset not found');
        return existing;
      }
      if (upload.state !== 'open')
        throw new DomainError('upload-closed', 409, 'Upload is not open');
      const item = this.itemRow(input.itemId);
      if (!item || item.deleted_at) throw new DomainError('not-found', 404, 'Item not found');
      if (upload.libraryId && upload.libraryId !== item.library_id) {
        throw new DomainError('conflict', 409, 'Upload belongs to another library');
      }
      if (this.librarySize(item.library_id) + input.size > this.limits.maxLibraryBytes) {
        throw new DomainError('quota-exceeded', 413, 'Library byte quota would be exceeded');
      }
      const timestamp = nowIso();
      this.db
        .prepare(
          `INSERT INTO blobs (sha256, size, md5, crc, created_at, location_id)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(sha256) DO NOTHING`,
        )
        .run(input.sha256, input.size, input.md5, input.crc, timestamp, input.locationId);
      const assetId = randomUUID();
      const placement = this.placeUpload(input, assetId, timestamp);
      this.db
        .prepare(
          `INSERT INTO assets (
            id, item_id, kind, display_name, relative_path, sha256, size, md5, crc, shareable,
            revision, created_at, updated_at, conflict_of
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          assetId,
          input.itemId,
          input.kind,
          placement.displayName,
          placement.relativePath,
          input.sha256,
          input.size,
          input.md5,
          input.crc,
          input.shareable ? 1 : 0,
          timestamp,
          timestamp,
          placement.conflictOf,
        );
      this.db
        .prepare(
          `UPDATE uploads SET state = 'completed', asset_id = ?, updated_at = ? WHERE id = ?`,
        )
        .run(assetId, timestamp, input.uploadId);
      this.insertChange(
        'asset',
        assetId,
        'upsert',
        item.library_id,
        input.itemId,
        !input.shareable,
        timestamp,
        input.deviceId ?? null,
      );
      if (placement.demoteId) {
        this.demoteLive(
          placement.demoteId,
          assetId,
          timestamp,
          item.library_id,
          input.itemId,
          input.deviceId ?? null,
        );
      }
      this.insertAudit(input.actorId, 'complete-upload', 'asset', assetId, {
        sha256: input.sha256,
      });
      const asset = this.getAsset(assetId);
      if (!asset) throw new DomainError('not-found', 404, 'Asset not found');
      return asset;
    });
  }

  /**
   * Advances the item revision and decides where this upload lands.
   *
   * A stale `baseRevision` means another device already wrote. For a ROM or a
   * BIOS that is a conflict the client must resolve by refetching. For a save it
   * is not, because refusing the write discards bytes that exist nowhere else.
   * The asset already at that path stays live and untouched, so a device
   * mid-download is unaffected, and this write lands beside it as a conflict
   * copy for a person to choose between. Neither digest is lost.
   */
  private placeUpload(
    input: {
      itemId: string;
      kind: AssetKind;
      displayName: string;
      relativePath: string;
      baseRevision: number;
    },
    assetId: string,
    timestamp: string,
  ): {
    relativePath: string;
    displayName: string;
    conflictOf: string | null;
    demoteId: string | null;
  } {
    const bumped = this.db
      .prepare(
        `UPDATE items SET revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
      )
      .run(timestamp, input.itemId, input.baseRevision);
    const unchanged = { relativePath: input.relativePath, displayName: input.displayName };
    if (bumped.changes > 0) {
      // A save written at the current revision is the one the writer just
      // played. It becomes the live file, and the bytes it replaces stay
      // beside it. The demotion runs after this asset is inserted, because
      // the replaced row has to point at an id that already exists.
      const live = isSaveAssetKind(input.kind)
        ? this.liveAt(input.itemId, input.relativePath)
        : null;
      return { ...unchanged, conflictOf: null, demoteId: live?.id ?? null };
    }
    if (!isSaveAssetKind(input.kind)) {
      throw new DomainError('conflict', 409, 'Item revision does not match');
    }
    const kept = { ...unchanged, demoteId: null };
    const advanced = this.db
      .prepare(
        `UPDATE items SET revision = revision + 1, updated_at = ?
           WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(timestamp, input.itemId);
    if (advanced.changes === 0) throw new DomainError('not-found', 404, 'Item not found');
    const live = this.one<AssetRow>(
      `SELECT * FROM assets WHERE item_id = ? AND relative_path = ? AND deleted_at IS NULL
         ORDER BY created_at DESC`,
      input.itemId,
      input.relativePath,
    );
    if (!live) return { ...kept, conflictOf: null };
    return {
      relativePath: `${input.relativePath}.conflict-${assetId.slice(0, 8)}`,
      displayName: `${input.displayName} (conflict)`,
      conflictOf: live.id,
      demoteId: null,
    };
  }

  /**
   * Makes a conflict copy the live file at its path. The bytes that were live
   * stay, renamed beside it, so choosing never discards a save.
   */
  adoptConflict(input: {
    assetId: string;
    actorId: string | null;
    deviceId?: string | null;
  }): AssetRecord {
    return this.transaction(() => {
      const chosen = this.getAsset(input.assetId);
      if (!chosen) throw new DomainError('not-found', 404, 'File not found');
      if (!isSaveAssetKind(chosen.kind)) {
        throw new DomainError('conflict', 409, 'Only a save can be chosen');
      }
      if (!chosen.conflictOf) return chosen;
      const canonical = chosen.relativePath.replace(/\.conflict-[0-9a-f]{8}$/, '');
      const live = this.liveAt(chosen.itemId, canonical);
      const item = this.itemRow(chosen.itemId);
      if (!item) throw new DomainError('not-found', 404, 'Item not found');
      const timestamp = nowIso();
      this.db
        .prepare(
          `UPDATE items SET revision = revision + 1, updated_at = ?
             WHERE id = ? AND deleted_at IS NULL`,
        )
        .run(timestamp, chosen.itemId);
      if (live && live.id !== chosen.id) {
        this.demoteLive(
          live.id,
          chosen.id,
          timestamp,
          item.library_id,
          chosen.itemId,
          input.deviceId ?? null,
        );
      }
      const name = chosen.displayName.endsWith(' (conflict)')
        ? chosen.displayName.slice(0, -' (conflict)'.length)
        : chosen.displayName;
      this.db
        .prepare(
          `UPDATE assets SET relative_path = ?, display_name = ?, conflict_of = NULL,
             revision = revision + 1, updated_at = ? WHERE id = ?`,
        )
        .run(canonical, name, timestamp, chosen.id);
      this.insertChange(
        'asset',
        chosen.id,
        'upsert',
        item.library_id,
        chosen.itemId,
        !chosen.shareable,
        timestamp,
        input.deviceId ?? null,
      );
      this.insertAudit(input.actorId, 'adopt-conflict', 'asset', chosen.id, {});
      const adopted = this.getAsset(chosen.id);
      if (!adopted) throw new DomainError('not-found', 404, 'File not found');
      return adopted;
    });
  }

  /** The save currently served at a path, which is the one a new write replaces. */
  private liveAt(itemId: string, relativePath: string): AssetRow | undefined {
    return this.one<AssetRow>(
      `SELECT * FROM assets
         WHERE item_id = ? AND relative_path = ? AND conflict_of IS NULL AND deleted_at IS NULL`,
      itemId,
      relativePath,
    );
  }

  /** Moves a live save aside so a chosen write can take its path. Both digests remain. */
  private demoteLive(
    liveId: string,
    successorId: string,
    timestamp: string,
    libraryId: string,
    itemId: string,
    deviceId: string | null,
  ): void {
    const live = this.one<AssetRow>(
      'SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL',
      liveId,
    );
    if (!live) return;
    const name = live.display_name.endsWith(' (conflict)')
      ? live.display_name
      : `${live.display_name} (conflict)`;
    this.db
      .prepare(
        `UPDATE assets SET relative_path = ?, display_name = ?, conflict_of = ?,
           revision = revision + 1, updated_at = ? WHERE id = ?`,
      )
      .run(
        `${live.relative_path}.conflict-${liveId.slice(0, 8)}`,
        name,
        successorId,
        timestamp,
        liveId,
      );
    this.insertChange(
      'asset',
      liveId,
      'upsert',
      libraryId,
      itemId,
      live.shareable === 0,
      timestamp,
      deviceId,
    );
  }

  abortUpload(id: string, actorId: string | null): boolean {
    const result = this.db
      .prepare(
        `UPDATE uploads SET state = 'aborted', updated_at = ? WHERE id = ? AND state = 'open'`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) return false;
    this.insertAudit(actorId, 'abort-upload', 'upload', id, {});
    return true;
  }

  getAsset(id: string): AssetRecord | null {
    const row = this.one<AssetRow>('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', id);
    return row ? mapAsset(row) : null;
  }

  deleteAsset(id: string, actorId: string, deviceId: string | null = null): boolean {
    return this.transaction(() => {
      const row = this.one<AssetRow & { library_id: string }>(
        `SELECT a.*, i.library_id FROM assets a JOIN items i ON i.id = a.item_id
         WHERE a.id = ? AND a.deleted_at IS NULL`,
        id,
      );
      if (!row) return false;
      const timestamp = nowIso();
      this.db
        .prepare(
          `UPDATE assets SET deleted_at = ?, deleted_by = ?, purge_after = ?, updated_at = ?
             WHERE id = ?`,
        )
        .run(timestamp, actorId, purgeDate(timestamp), timestamp, id);
      this.insertChange(
        'asset',
        id,
        'delete',
        row.library_id,
        row.item_id,
        row.shareable === 0,
        timestamp,
        deviceId,
      );
      this.insertAudit(actorId, 'delete-asset', 'asset', id, {});
      return true;
    });
  }

  /** A file whether live or in the trash, for deciding access before a restore. */
  assetIncludingDeleted(id: string): AssetRecord | null {
    const row = this.one<AssetRow>('SELECT * FROM assets WHERE id = ?', id);
    return row ? mapAsset(row) : null;
  }

  listTrash(input: { libraryId: string | null; after: TrashPosition | null; limit: number }): {
    entries: TrashEntryRecord[];
    next: TrashPosition | null;
  } {
    return this.trash.list(input);
  }

  restoreItem(id: string, actorId: string, deviceId: string | null = null): ItemRecord {
    this.trash.restoreItem(id, actorId, deviceId);
    const item = this.getItem(id);
    if (!item) throw new DomainError('not-found', 404, 'Item not found');
    return item;
  }

  restoreAsset(id: string, actorId: string, deviceId: string | null = null): AssetRecord {
    this.trash.restoreAsset(id, actorId, deviceId);
    const asset = this.getAsset(id);
    if (!asset) throw new DomainError('not-found', 404, 'File not found');
    return asset;
  }

  purgeExpired(now: string, limit: number): PurgeResult {
    return this.trash.purgeExpired(now, limit);
  }

  unreferencedBlobs(
    limit: number,
    after: string | null = null,
  ): { sha256: string; locationId: string | null }[] {
    return this.trash.unreferencedBlobs(limit, after);
  }

  blobReferenced(sha256: string): boolean {
    return this.trash.blobReferenced(sha256);
  }

  forgetBlob(sha256: string): boolean {
    return this.trash.forgetBlob(sha256);
  }

  /** The game a ROM digest names, or a scanned file with that digest and no game entry yet. */
  gameForMd5(md5: string): GameForDigest | null {
    return gameForMd5(this.db, md5);
  }

  gameForRomFile(input: {
    systemIdentifier: string;
    filename: string;
    size: number | null;
  }): GameForDigest | null {
    return gameForRomFile(this.db, input);
  }

  importedSaveKeys(origin: string): Set<string> {
    return importedSaveKeys(this.db, origin);
  }

  recordSaveImport(input: SaveImportRecord): void {
    recordSaveImport(this.db, input, nowIso());
  }

  liveSaveWithDigest(itemId: string, sha256: string): string | null {
    return liveSaveWithDigest(this.db, itemId, sha256);
  }

  gameForSource(sourceId: string): ItemRecord | null {
    const linked = this.one<{ item_id: string }>(
      'SELECT item_id FROM game_source_copies WHERE source_id = ?',
      sourceId,
    );
    return linked ? this.getItem(linked.item_id) : null;
  }

  gameSourceCopies(itemId: string): SourceFileRecord[] {
    const rows = this.db
      .prepare(`SELECT s.*, r.library_id, ${sourceMatchColumns}
      FROM game_source_copies g JOIN live_source_files s ON s.id = g.source_id
      JOIN content_roots r ON r.id = s.root_id JOIN items i ON i.id = g.item_id
      WHERE g.item_id = ? AND i.deleted_at IS NULL AND r.library_id = i.library_id
        AND s.kind = 'rom' AND s.group_anchor IS NULL ORDER BY s.id`)
      .all(itemId) as SourceRow[];
    return rows.map(mapSource);
  }

  /** gameSourceCopies for many games in one query; a game with none maps to an empty list. */
  gameSourceCopiesFor(itemIds: readonly string[]): Map<string, SourceFileRecord[]> {
    const copies = new Map<string, SourceFileRecord[]>(itemIds.map((id) => [id, []]));
    if (itemIds.length === 0) return copies;
    const rows = this.db
      .prepare(`SELECT s.*, r.library_id, ${sourceMatchColumns}, g.item_id AS linked_item_id
      FROM game_source_copies g JOIN live_source_files s ON s.id = g.source_id
      JOIN content_roots r ON r.id = s.root_id JOIN items i ON i.id = g.item_id
      WHERE g.item_id IN (SELECT value FROM json_each(?)) AND i.deleted_at IS NULL
        AND r.library_id = i.library_id AND s.kind = 'rom' AND s.group_anchor IS NULL
      ORDER BY g.item_id, s.id`)
      .all(JSON.stringify(itemIds)) as unknown as (SourceRow & { linked_item_id: string })[];
    for (const row of rows) copies.get(row.linked_item_id)?.push(mapSource(row));
    return copies;
  }

  linkGameSource(sourceId: string, itemId: string | null, actorId: string): void {
    this.transaction(() => {
      const source = this.getSource(sourceId);
      if (!source) throw new DomainError('not-found', 404, 'Source not found');
      if (itemId) {
        const item = this.getItem(itemId);
        if (!item) throw new DomainError('not-found', 404, 'Game not found');
        if (
          source.libraryId !== item.libraryId ||
          source.systemId !== item.systemIdentifier ||
          source.kind !== 'rom' ||
          source.groupAnchor
        )
          throw new DomainError(
            'invalid-body',
            400,
            'Choose a game from the same library and system',
          );
        this.db
          .prepare(`INSERT INTO game_source_copies(source_id, item_id) VALUES (?, ?)
          ON CONFLICT(source_id) DO UPDATE SET item_id = excluded.item_id`)
          .run(sourceId, itemId);
      } else this.db.prepare('DELETE FROM game_source_copies WHERE source_id = ?').run(sourceId);
      this.insertChange(
        'source',
        sourceId,
        'upsert',
        source.libraryId,
        null,
        false,
        nowIso(),
        null,
      );
      this.insertAudit(actorId, 'link-game-source', 'source', sourceId, { itemId: itemId ?? '' });
    });
  }

  manifest(itemId: string): { revision: number; files: AssetRecord[] } | null {
    const item = this.getItem(itemId);
    if (!item) return null;
    const rows = this.db
      .prepare(
        'SELECT * FROM assets WHERE item_id = ? AND deleted_at IS NULL ORDER BY relative_path',
      )
      .all(itemId) as unknown as AssetRow[];
    return { revision: item.revision, files: rows.map(mapAsset) };
  }

  /** Same-connection writes (including ACLs without feed events) plus other connections' commits. */
  browseStamp(): string {
    const row = this.db
      .prepare(
        'SELECT total_changes() AS writes, data_version AS external FROM pragma_data_version',
      )
      .get();
    return `${Number(row?.writes) - this.deviceUsageWrites}:${String(row?.external)}`;
  }

  indexedRoot(id: string) {
    return this.one<{ availability: string; medium: string | null }>(
      'SELECT availability,medium FROM content_roots WHERE id=?',
      id,
    );
  }

  currentChangeCursor(): number {
    const row = this.db.prepare('SELECT MAX(cursor) AS cursor FROM change_log').get();
    return Number(row?.cursor ?? 0);
  }

  changes(input: {
    after: number;
    limit: number;
    libraryIds: string[];
    includeSensitive: boolean;
    itemId: string | null;
    excludeDeviceId?: string | null;
  }): { changes: ChangeRecord[]; nextCursor: number } {
    if (input.libraryIds.length === 0) return { changes: [], nextCursor: input.after };
    const placeholders = input.libraryIds.map(() => '?').join(', ');
    const params: SQLInputValue[] = [input.after, ...input.libraryIds];
    let sql = `SELECT * FROM change_log WHERE cursor > ? AND library_id IN (${placeholders})`;
    if (!input.includeSensitive) sql += ' AND sensitive = 0';
    if (input.itemId) {
      sql += ' AND item_id = ?';
      params.push(input.itemId);
    }
    if (input.excludeDeviceId) {
      sql += ' AND (device_id IS NULL OR device_id != ?)';
      params.push(input.excludeDeviceId);
    }
    sql += ' ORDER BY cursor LIMIT ?';
    params.push(input.limit);
    const rows = this.db.prepare(sql).all(...params) as Array<{
      cursor: number;
      entity_type: string;
      entity_id: string;
      op: 'upsert' | 'delete';
      library_id: string | null;
      item_id: string | null;
      sensitive: number;
      recorded_at: string;
    }>;
    const changes = rows.map((row) => ({
      cursor: Number(row.cursor),
      entityType: row.entity_type,
      entityId: row.entity_id,
      op: row.op,
      libraryId: row.library_id,
      itemId: row.item_id,
      sensitive: row.sensitive === 1,
      recordedAt: row.recorded_at,
    }));
    const last = changes.at(-1);
    return { changes, nextCursor: last ? last.cursor : input.after };
  }

  visibleLibraryIds(actor: Actor): string[] {
    if (actor.kind === 'guest') return [actor.libraryId];
    const seeAll = actor.isOwner || actor.localTrust === true;
    return this.listLibraries(actor.userId, seeAll).map((library) => library.id);
  }

  createGuestGrant(input: {
    tokenHash: string;
    libraryId: string;
    itemId: string | null;
    capabilities: GuestCapability[];
    expiresAt: string;
    createdBy: string;
  }): { id: string } {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO guest_grants (
          id, token_hash, library_id, item_id, capabilities_json, expires_at, created_at, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.tokenHash,
        input.libraryId,
        input.itemId,
        JSON.stringify(input.capabilities),
        input.expiresAt,
        nowIso(),
        input.createdBy,
      );
    this.insertAudit(input.createdBy, 'create-guest-grant', 'guest-grant', id, {
      libraryId: input.libraryId,
    });
    return { id };
  }

  /** The library used to authorize grant management, without exposing token material. */
  guestGrantLibraryId(id: string): string | null {
    const row = this.db.prepare('SELECT library_id FROM guest_grants WHERE id = ?').get(id) as
      | { library_id: string }
      | undefined;
    return row?.library_id ?? null;
  }

  revokeGuestGrant(id: string, actorId: string): boolean {
    const result = this.db
      .prepare('UPDATE guest_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(nowIso(), id);
    if (result.changes === 0) return false;
    this.insertAudit(actorId, 'revoke-guest-grant', 'guest-grant', id, {});
    return true;
  }

  /**
   * Grants the owner can review. The select names every column except
   * `token_hash`, so a list response cannot carry the secret or its digest.
   */
  listGuestGrants(limit: number): Array<{
    id: string;
    libraryId: string;
    itemId: string | null;
    capabilities: GuestCapability[];
    expiresAt: string;
    createdAt: string;
    revokedAt: string | null;
    createdBy: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, library_id, item_id, capabilities_json, expires_at, created_at,
           revoked_at, created_by
         FROM guest_grants ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(limit) as GuestGrantRow[];
    return rows.map((row) => ({
      id: row.id,
      libraryId: row.library_id,
      itemId: row.item_id,
      capabilities: parseCapabilities(row.capabilities_json),
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      createdBy: row.created_by,
    }));
  }

  createWebDavCredential(input: {
    userId: string;
    name: string;
    username: string;
    ha1Md5: string;
    ha1Sha256: string;
    expiresAt: string;
  }): WebDavCredentialRecord {
    if (
      !input.name ||
      input.name.trim() !== input.name ||
      input.name.length > 80 ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: labels must not contain controls
      /[\u0000-\u001f\u007f]/.test(input.name) ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(input.username) ||
      !/^[a-f0-9]{32}$/.test(input.ha1Md5) ||
      !/^[a-f0-9]{64}$/.test(input.ha1Sha256) ||
      !Number.isFinite(Date.parse(input.expiresAt)) ||
      input.expiresAt <= nowIso()
    ) {
      throw new DomainError('invalid-body', 400, 'Invalid WebDAV credential');
    }
    return this.transaction(() => {
      const count = this.one<{ count: number }>(
        'SELECT COUNT(*) AS count FROM webdav_credentials WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?',
        input.userId,
        nowIso(),
      );
      if ((count?.count ?? 0) >= 32)
        throw new DomainError('quota-exceeded', 409, 'Too many active WebDAV credentials');
      const credential: WebDavCredentialRecord = {
        id: randomUUID(),
        name: input.name,
        username: input.username,
        expiresAt: input.expiresAt,
        createdAt: nowIso(),
        revokedAt: null,
      };
      this.db
        .prepare(`INSERT INTO webdav_credentials
        (id,user_id,name,username,ha1_md5,ha1_sha256,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(
          credential.id,
          input.userId,
          input.name,
          input.username,
          input.ha1Md5,
          input.ha1Sha256,
          input.expiresAt,
          credential.createdAt,
        );
      this.insertAudit(
        input.userId,
        'create-webdav-credential',
        'webdav-credential',
        credential.id,
        { name: input.name },
      );
      return credential;
    });
  }

  listWebDavCredentials(userId: string): WebDavCredentialRecord[] {
    return this.db
      .prepare(`SELECT id,name,username,expires_at AS expiresAt,
      created_at AS createdAt,revoked_at AS revokedAt FROM webdav_credentials
      WHERE user_id = ? ORDER BY created_at,id`)
      .all(userId) as unknown as WebDavCredentialRecord[];
  }

  findWebDavCredential(username: string): {
    id: string;
    userId: string;
    accountUsername: string;
    isOwner: boolean;
    ha1Md5: string;
    ha1Sha256: string;
    expiresAt: string;
    revokedAt: string | null;
  } | null {
    const row = this.one<{
      id: string;
      userId: string;
      accountUsername: string;
      isOwner: number;
      ha1Md5: string;
      ha1Sha256: string;
      expiresAt: string;
      revokedAt: string | null;
    }>(
      `SELECT d.id,d.user_id AS userId,u.username AS accountUsername,u.is_owner AS isOwner,
       d.ha1_md5 AS ha1Md5,d.ha1_sha256 AS ha1Sha256,d.expires_at AS expiresAt,d.revoked_at AS revokedAt
       FROM webdav_credentials d JOIN users u ON u.id = d.user_id
       WHERE d.username = ? AND d.revoked_at IS NULL AND d.expires_at > ?`,
      username,
      nowIso(),
    );
    return row ? { ...row, isOwner: row.isOwner === 1 } : null;
  }

  revokeWebDavCredential(id: string, userId: string): boolean {
    const result = this.db
      .prepare(`UPDATE webdav_credentials SET revoked_at = ?
      WHERE id = ? AND user_id = ? AND revoked_at IS NULL`)
      .run(nowIso(), id, userId);
    if (result.changes === 0) return false;
    this.insertAudit(userId, 'revoke-webdav-credential', 'webdav-credential', id, {});
    return true;
  }

  listDeviceTokens(userId: string): Array<{
    id: string;
    name: string;
    scopes: ItemPermission[];
    expiresAt: string | null;
    createdAt: string;
    revokedAt: string | null;
    lastUsedAt: string | null;
  }> {
    const rows = this.db
      .prepare(`SELECT id,name,scopes_json AS scopesJson,
      expires_at AS expiresAt,created_at AS createdAt,revoked_at AS revokedAt,
      last_used_at AS lastUsedAt FROM device_tokens WHERE user_id = ? ORDER BY created_at,id`)
      .all(userId) as unknown as Array<{
      id: string;
      name: string;
      scopesJson: string;
      expiresAt: string | null;
      createdAt: string;
      revokedAt: string | null;
      lastUsedAt: string | null;
    }>;
    return rows.map(({ scopesJson, ...metadata }) => ({
      ...metadata,
      scopes: JSON.parse(scopesJson) as ItemPermission[],
    }));
  }

  createDeviceToken(input: {
    userId: string;
    name: string;
    tokenHash: string;
    scopes: ItemPermission[];
    expiresAt: string | null;
  }): { id: string } {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO device_tokens (
          id, user_id, name, token_hash, scopes_json, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.name,
        input.tokenHash,
        JSON.stringify(input.scopes),
        input.expiresAt,
        nowIso(),
      );
    this.insertAudit(input.userId, 'create-device-token', 'device-token', id, { name: input.name });
    return { id };
  }

  revokeDeviceToken(id: string, userId: string): boolean {
    const result = this.db
      .prepare(
        'UPDATE device_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
      )
      .run(nowIso(), id, userId);
    if (result.changes === 0) return false;
    this.insertAudit(userId, 'revoke-device-token', 'device-token', id, {});
    return true;
  }

  listAudit(limit: number): Array<{
    id: number;
    at: string;
    actorId: string | null;
    action: string;
    resourceType: string | null;
    resourceId: string | null;
  }> {
    const rows = this.db
      .prepare(
        'SELECT id, at, actor_id, action, resource_type, resource_id FROM audit_events ORDER BY id DESC LIMIT ?',
      )
      .all(limit) as Array<{
      id: number;
      at: string;
      actor_id: string | null;
      action: string;
      resource_type: string | null;
      resource_id: string | null;
    }>;
    return rows.map((row) => ({
      id: Number(row.id),
      at: row.at,
      actorId: row.actor_id,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
    }));
  }

  auditContains(action: string, secret: string): boolean {
    const rows = this.db
      .prepare('SELECT detail_json FROM audit_events WHERE action = ?')
      .all(action) as Array<{ detail_json: string }>;
    return rows.some((row) => row.detail_json.includes(secret));
  }

  getIdempotency(
    actorKey: string,
    key: string,
  ): { requestHash: string; statusCode: number; responseJson: string } | null {
    const row = this.one<{ request_hash: string; status_code: number; response_json: string }>(
      'SELECT request_hash, status_code, response_json FROM idempotency_keys WHERE actor_key = ? AND idempotency_key = ?',
      actorKey,
      key,
    );
    if (!row) return null;
    return {
      requestHash: row.request_hash,
      statusCode: Number(row.status_code),
      responseJson: row.response_json,
    };
  }

  saveIdempotency(input: {
    actorKey: string;
    key: string;
    requestHash: string;
    statusCode: number;
    responseJson: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO idempotency_keys (
          actor_key, idempotency_key, request_hash, status_code, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.actorKey,
        input.key,
        input.requestHash,
        input.statusCode,
        input.responseJson,
        nowIso(),
      );
  }

  private migrate(): void {
    for (const migration of pendingMigrations(this.appliedVersions())) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(migration.sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(migration.version, nowIso());
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  private appliedVersions(): ReadonlySet<number> | null {
    const ledger = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get() as { name: string } | undefined;
    if (!ledger) return null;
    const rows = this.db.prepare('SELECT version FROM schema_migrations').all() as {
      version: number;
    }[];
    return new Set(rows.map((row) => Number(row.version)));
  }

  private serverRow(): { serverId: string; displayName: string; bootstrapped: boolean } {
    const row = this.one<{
      server_id: string;
      display_name: string;
      bootstrapped_at: string | null;
    }>('SELECT server_id, display_name, bootstrapped_at FROM server_state WHERE id = 1');
    if (!row) throw new DomainError('uninitialized', 500, 'Server state is missing');
    return {
      serverId: row.server_id,
      displayName: row.display_name,
      bootstrapped: row.bootstrapped_at !== null,
    };
  }

  private insertSession(
    userId: string,
    sessionHash: string,
    createdAt: string,
    remember = false,
  ): string {
    const expiresAt = futureIso(remember ? this.rememberedTtlMs : this.limits.sessionTtlMs);
    this.db
      .prepare(
        'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), userId, sessionHash, expiresAt, createdAt);
    return expiresAt;
  }

  private insertChange(
    entityType: string,
    entityId: string,
    op: 'upsert' | 'delete',
    libraryId: string | null,
    itemId: string | null,
    sensitive: boolean,
    recordedAt: string,
    deviceId: string | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO change_log (
          entity_type, entity_id, op, library_id, item_id, sensitive, recorded_at, device_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(entityType, entityId, op, libraryId, itemId, sensitive ? 1 : 0, recordedAt, deviceId);
  }

  private insertAudit(
    actorId: string | null,
    action: string,
    resourceType: string | null,
    resourceId: string | null,
    detail: Record<string, string>,
  ): void {
    this.db
      .prepare(
        'INSERT INTO audit_events (at, actor_id, action, resource_type, resource_id, detail_json) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(nowIso(), actorId, action, resourceType, resourceId, JSON.stringify(detail));
  }

  private itemRow(id: string): ItemRow | undefined {
    return this.one<ItemRow>('SELECT * FROM items WHERE id = ?', id);
  }

  /** A consistent read: a deferred transaction, which takes no write lock unless it writes. */
  private readTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
}

/** Device numbers can change when macOS remounts a volume. At the same path in
 * a registered root, retain choices only when inode, birth time, size and mtime
 * all agree. Changed identity stamps still invalidate cached ROM identification. */
function sameFileAfterRemount(prior: SourceRow, file: SourceInspection): boolean {
  const before = prior.filesystem_identity?.split(':');
  const after = file.filesystemIdentity?.split(':');
  return Boolean(
    before?.length === 3 &&
      after?.length === 3 &&
      before[0] !== after[0] &&
      before[1] === after[1] &&
      before[2] === after[2] &&
      prior.size === file.size &&
      prior.mtime_ms !== null &&
      prior.mtime_ms === file.mtimeMs,
  );
}

type StorageLocationRow = {
  id: string;
  label: string;
  path: string;
  created_at: string;
};

interface ItemRow {
  id: string;
  library_id: string;
  system_identifier: string;
  title: string;
  md5: string | null;
  crc: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface AssetRow {
  id: string;
  item_id: string;
  kind: AssetKind;
  display_name: string;
  relative_path: string;
  sha256: string;
  size: number;
  md5: string | null;
  crc: string | null;
  shareable: number;
  revision: number;
  created_at: string;
  updated_at: string;
  conflict_of: string | null;
}

type ContentRootRow = {
  id: string;
  path: string;
  label: string;
  library_id: string | null;
  created_at: string;
};

type SourceRow = {
  missing_at: string | null;
  original_relative_path: string | null;
  matched_title?: string | null;
  matched_system_id?: string | null;
  /** The saved front cover's digest; an empty string for one saved before digests were kept. */
  saved_artwork?: string | null;
  matched_metadata?: string | null;
  id: string;
  root_id: string;
  library_id: string | null;
  relative_path: string;
  display_name: string;
  size: number;
  blocks: number;
  kind: string;
  system_id: string | null;
  availability: string;
  group_anchor: string | null;
  group_members_json: string;
  group_error: string | null;
  filesystem_identity: string | null;
  mtime_ms: number | null;
};

const DETAIL_KEYS = SOURCE_DETAIL_KEYS;

/** The details a person reads on a game card; match evidence stays on the selections route. */
function sourceDetails(json: string | null | undefined): { details?: SourceDetails } {
  if (!json) return {};
  let metadata: unknown;
  try {
    metadata = JSON.parse(json);
  } catch {
    return {};
  }
  if (!metadata || typeof metadata !== 'object') return {};
  const details: SourceDetails = {};
  for (const key of DETAIL_KEYS) {
    const value = (metadata as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim()) details[key] = value.trim().slice(0, 2000);
  }
  return Object.keys(details).length ? { details } : {};
}

function mapSource(row: SourceRow): SourceFileRecord {
  return {
    id: row.id,
    rootId: row.root_id,
    libraryId: row.library_id,
    relativePath: row.relative_path,
    displayName: row.display_name,
    size: row.size,
    blocks: row.blocks,
    kind: row.kind as SourceFileRecord['kind'],
    systemId: row.matched_system_id === undefined ? row.system_id : row.matched_system_id,
    ...(row.matched_title ? { title: row.matched_title } : {}),
    ...(row.saved_artwork != null
      ? {
          artworkAvailable: true,
          ...(row.saved_artwork ? { artworkVersion: row.saved_artwork } : {}),
        }
      : {}),
    ...sourceDetails(row.matched_metadata),
    availability: row.availability as SourceAvailability,
    groupAnchor: row.group_anchor,
    groupMembers: JSON.parse(row.group_members_json),
    groupError: row.group_error,
  };
}

function identityCounts(identities: Array<string | null | undefined>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const identity of identities)
    if (identity) counts.set(identity, (counts.get(identity) ?? 0) + 1);
  return counts;
}

function assertInspection(file: SourceInspection): void {
  assertSourcePath(file.relativePath);
  assertSourceKind(file.kind);
  if (file.groupAnchor) assertSourcePath(file.groupAnchor);
  if ((file.groupMembers?.length ?? 0) > 512)
    throw new DomainError('invalid-body', 400, 'Disc group has too many members');
  for (const member of file.groupMembers ?? []) assertSourcePath(member);
  if (file.filesystemIdentity != null && !/^\d+:[1-9]\d*:[1-9]\d*$/.test(file.filesystemIdentity))
    throw new DomainError('invalid-body', 400, 'Invalid filesystem identity');
  if (file.mtimeMs != null && !Number.isFinite(file.mtimeMs))
    throw new DomainError('invalid-body', 400, 'Invalid filesystem modification time');
}

function assertSourcePath(path: string): void {
  if (!path || path.startsWith('/') || path.split('/').includes('..')) {
    throw new DomainError('invalid-body', 400, 'A scanned path must stay inside the folder');
  }
}

function assertSourceKind(kind: string): void {
  if (
    kind !== 'rom' &&
    kind !== 'battery_save' &&
    kind !== 'save_state' &&
    kind !== 'screenshot' &&
    kind !== 'artwork' &&
    kind !== 'bios' &&
    kind !== 'system_file'
  ) {
    throw new DomainError('invalid-body', 400, 'Source kind is not supported');
  }
}

function sensitiveKind(kind: string): boolean {
  return kind === 'bios' || kind === 'system_file';
}

type GuestGrantRow = {
  id: string;
  library_id: string;
  item_id: string | null;
  capabilities_json: string;
  expires_at: string;
  created_at: string;
  revoked_at: string | null;
  created_by: string;
};

function mapContentRoot(row: ContentRootRow): ContentRootRecord {
  return {
    id: row.id,
    path: row.path,
    label: row.label,
    libraryId: row.library_id,
    createdAt: row.created_at,
  };
}

function mapLibrary(row: {
  id: string;
  name: string;
  owner_id: string;
  revision: number;
  created_at: string;
}): LibraryRecord {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    revision: Number(row.revision),
    createdAt: row.created_at,
  };
}

function mapItem(row: ItemRow): ItemRecord {
  return {
    id: row.id,
    libraryId: row.library_id,
    systemIdentifier: row.system_identifier,
    title: row.title,
    md5: row.md5,
    crc: row.crc,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAsset(row: AssetRow): AssetRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    kind: row.kind,
    displayName: row.display_name,
    relativePath: row.relative_path,
    sha256: row.sha256,
    size: Number(row.size),
    md5: row.md5,
    crc: row.crc,
    shareable: row.shareable === 1,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    conflictOf: row.conflict_of ?? null,
  };
}

function parsePermissions(value: string): ItemPermission[] {
  const allowed = new Set<ItemPermission>(['read', 'write', 'admin']);
  return parseStrings(value).filter((item): item is ItemPermission =>
    allowed.has(item as ItemPermission),
  );
}

function parseCapabilities(value: string): GuestCapability[] {
  const allowed = new Set<GuestCapability>(['read', 'write', 'share_restricted']);
  return parseStrings(value).filter((item): item is GuestCapability =>
    allowed.has(item as GuestCapability),
  );
}

function parseStrings(value: string): string[] {
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}
