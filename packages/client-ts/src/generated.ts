// Generated from packages/protocol/openapi/openapi.yaml. Do not edit.

export interface ServerUpdateSettings {
  channel: string;
  mode: string;
}

export interface ServerUpdateDecision {
  action: string;
  buildId?: string;
}

export interface ServerUpdateBuild {
  id: string;
  version: string;
  channel: string;
  builtAt?: string;
}

export interface ServerUpdateHistoryEntry {
  build: ServerUpdateBuild;
  at: string;
  outcome: string;
}

export interface ServerUpdateStatus {
  supported: boolean;
  settings: ServerUpdateSettings;
  current?: ServerUpdateBuild;
  available?: ServerUpdateBuild;
  phase: string;
  prompt: boolean;
  message?: string;
  lastCheckedAt?: string;
  history?: ServerUpdateHistoryEntry[];
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string | null;
  instance?: string | null;
  requestId?: string | null;
}

export interface Capabilities {
  serverId?: string;
  protocol: ProtocolInfo;
  minClientVersion: string;
  features: FeatureFlags;
  limits: Limits;
  authentication: string[];
  bootstrapped?: boolean;
  trash?: TrashPolicy;
  secureAccess?: SecureAccess;
}

export interface SecureAccess {
  port: number;
  profilePath: string;
  certificatePath: string;
  fingerprint: string;
  names?: string[];
}

export interface TrashPolicy {
  retentionDays: number;
}

export interface TrashEntry {
  kind: string;
  id: string;
  name: string;
  libraryId: string;
  itemId: string;
  itemTitle: string;
  systemIdentifier: string;
  size: number;
  fileCount: number;
  deletedAt: string;
  deletedBy?: TrashActor;
  purgeAfter: string;
  itemDeleted: boolean;
}

export interface TrashActor {
  id: string;
  name?: string;
}

export interface TrashPage {
  entries: TrashEntry[];
  nextCursor: string | null;
}

export interface ProtocolInfo {
  major: number;
  minor: number;
  path: string;
}

export interface FeatureFlags {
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
  icloudSaves?: boolean;
  romDownloadSummaries?: boolean;
  gameCompanions?: boolean;
  gameCopySelection?: boolean;
  sourceDetailsWrite?: boolean;
  librarySnapshot?: boolean;
  localOwnerSignIn?: boolean;
  networkShares?: boolean;
}

export interface PlayerCoreResource {
  url: string;
  sha256: string;
  sizeBytes: number;
}

export interface PlayerCoreDescriptor {
  version: number;
  id: string;
  name: string;
  systems: string[];
  runtime: string;
  threaded: boolean;
  filesystem: string;
  saveCompletion: string;
  frontendCommit: string;
  coreCommit: string;
  emscriptenVersion: string;
  contentExtension: string;
  maxContentBytes: number;
  loader: PlayerCoreResource;
  wasm: PlayerCoreResource;
}

export interface WebPlayerAsset {
  name: string;
  url: string;
  sha256: string;
  sizeBytes: number;
}

export interface WebPlayerDescriptor {
  profileVersion: number;
  id: string;
  name: string;
  systems: string[];
  runtime: string;
  filesystem: string;
  systemFilesDirectory?: string;
  defaultInputLayout?: string;
  defaultCoreOptions?: Record<string, unknown>;
  threaded: boolean;
  saveCompletion: string;
  contentExtensions: string[];
  maxContentBytes: number;
  buildVersion: string;
  loader: PlayerCoreResource;
  wasm: PlayerCoreResource;
  assets: WebPlayerAsset[];
}

export interface PlayerIsolationDraft {
  profileId: string;
}

export interface PlayerIsolationSession {
  id: string;
  url: string;
  expiresAt: string;
}

export interface PlayerConfiguration {
  enabled?: boolean;
  default?: boolean;
}

export interface PlayerInstallation {
  profile: WebPlayerDescriptor;
  enabled: boolean;
  source: string;
  removable: boolean;
  updateAvailable?: boolean;
}

export interface PlayerCatalogEntry {
  id: string;
  name: string;
  systems: string[];
  description: string;
  available: boolean;
  reason: string | null;
  downloadBytes: number | null;
}

export interface PlayerManagement {
  items: PlayerInstallation[];
  defaultProfileId: string | null;
  available: PlayerCatalogEntry[];
}

export interface WebPlayerCatalog {
  items: WebPlayerDescriptor[];
  defaultProfileId: string | null;
}

export interface Limits {
  maxUploadBytes: number;
  maxPageSize: number;
}

export interface SystemSummary {
  identifier: string;
  name: string;
  maker?: string;
}

export interface SystemList {
  systems: SystemSummary[];
  closed: boolean;
}

export interface Library {
  id: string;
  name: string;
  canCreateItems?: boolean;
  ownerId: string;
  revision: number;
  createdAt: string;
}

export interface LibraryList {
  items: Library[];
  nextCursor: string | null;
}

export interface LibraryDraft {
  name: string;
}

export interface FolderEntry {
  name: string;
  path: string;
}

export interface FolderPlace {
  label: string;
  path: string;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  entries: FolderEntry[];
  places: FolderPlace[];
}

export interface WebDavCredential {
  id: string;
  name: string;
  username: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface WebDavCredentialList {
  items: WebDavCredential[];
}

export interface WebDavCredentialDraft {
  name: string;
  expiresInSeconds?: number;
}

export interface WebDavCredentialCreated {
  credential: WebDavCredential;
  password: string;
}

export interface StorageLocation {
  id: string;
  path: string;
  label: string;
  createdAt: string;
  online: boolean;
}

export interface StorageLocationList {
  items: StorageLocation[];
  writeLocationId: string | null;
}

export interface StorageLocationDraft {
  path: string;
  label: string;
}

export interface StorageWriteTarget {
  id: string | null;
}

export interface ContentRoot {
  id: string;
  path: string;
  label: string;
  libraryId: string | null;
  createdAt: string;
}

export interface ContentRootList {
  items: ContentRoot[];
  nextCursor: string | null;
}

export interface ContentRootDraft {
  path: string;
  label: string;
  libraryId?: string | null;
  watch?: boolean;
  organize?: boolean;
}

export interface NetworkShare {
  id: string;
  address: string;
  username: string | null;
  path: string;
  rootId: string | null;
  state: string;
  problem?: string;
  createdAt: string;
}

export interface NetworkShareList {
  items: NetworkShare[];
  nextCursor: string | null;
}

export interface NetworkShareDraft {
  address: string;
  username?: string;
  password?: string;
  label?: string;
  libraryId?: string | null;
  watch?: boolean;
}

export interface ContentRootScan {
  rootId: string;
  medium: string;
  online: boolean;
  count: number;
}

export interface SourceFile {
  id: string;
  rootId: string;
  libraryId: string | null;
  name: string;
  kind: string;
  size: number;
  systemId: string | null;
  availability: string;
  medium: string;
  title?: string;
  artworkAvailable?: boolean;
  artworkPath?: string;
  artworkVersion?: string;
  details?: SourceDetails;
  groupFileCount?: number;
  groupError?: string | null;
  contentPath: string;
}

export interface SourceDetails {
  publisher?: string;
  developer?: string;
  year?: string;
  genre?: string;
  region?: string;
  language?: string;
  description?: string;
}

export interface SourceDetailsDraft {
  title: string;
  details?: unknown;
}

export interface MatchingPlugin {
  id: string;
  name: string;
  kind: string;
  capabilities: string[];
  network: boolean;
}

export interface MatchingPluginList {
  plugins: MatchingPlugin[];
}

export interface FolderWatchPolicy {
  rootId: string;
  enabled: boolean;
  state: string;
  lastScanAt?: string;
  warning?: string;
}

export interface FolderWatchPolicyDraft {
  enabled: boolean;
}

export interface DiscConversionPolicy {
  enabled: boolean;
  keepOriginals: boolean;
}

export interface DiscConversionDraft {
  keepOriginals?: boolean;
}

export interface DiscConversionResult {
  sourceId: string;
  name: string;
  keptOriginals: boolean;
}

export interface SourceOrganizationPolicy {
  sourceRootId: string;
  enabled: boolean;
  mode?: string;
  targetRootId?: string;
  enabledAt?: string;
}

export interface SourceOrganizationPolicyDraft {
  enabled: boolean;
  planId?: string;
}

export interface FolderOrganizationPreview {
  planId: string;
  examples: Record<string, unknown>[];
}

export interface AutomaticOrganizationOutcome {
  status: string;
  sourceId?: string;
  warning?: string;
}

export interface SourceOrganizationDraft {
  mode: string;
  targetRootId: string;
}

export interface SourceOrganizationApply {
  planId: string;
}

export interface SourceOrganizationPreview {
  planId: string;
  sourceId: string;
  mode: string;
  sourceRootId: string;
  targetRootId: string;
  sourceRelativePath: string;
  targetRelativePath: string;
  expiresAt: string;
  files?: SourceOrganizationFile[];
}

export interface SourceOrganizationFile {
  sourceRelativePath: string;
  targetRelativePath: string;
}

export interface SourceOrganizationResult {
  sourceId: string;
  originalSourceId: string;
  warning?: string;
  mode: string;
  targetRootId: string;
  targetRelativePath: string;
}

export interface MatchingOptions {
  online?: boolean;
  checksum?: boolean;
  autoSave?: boolean;
  refreshCatalogs?: boolean;
  allowExactNames?: boolean;
  providerIds?: string[];
  managerId?: string;
}

export interface MatchingCandidate {
  id: string;
  providerId: string;
  kind: string;
  title: string;
  confidence: string;
  metadata: Record<string, unknown>;
  fileId?: string;
  url?: string;
}

export interface SavedSourceMatch {
  id: string;
  providerId: string;
  kind: string;
  artworkRole?: string;
  title: string;
  confidence: string;
  metadata: Record<string, unknown>;
  originFileId?: string;
  originUrl?: string;
  contentAvailable: boolean;
  contentType: string | null;
  fileName: string | null;
  updatedAt: string;
}

export interface SourceMatchSelections {
  automaticOrganization?: AutomaticOrganizationOutcome;
  sourceId: string;
  revision: number;
  lookupHints?: SourceLookupHints;
  matches: SavedSourceMatch[];
}

export interface SourceLookupHints {
  title: string | null;
  systemId: string | null;
}

export interface SourceMatchSelectionDraft {
  requestId: string;
  candidateId: string;
  expectedRevision: number;
}

export interface MatchingProblem {
  providerId: string;
  code: string;
}

export interface SourceMatches {
  sourceId: string;
  requestId: string;
  automatic?: MatchingAutomaticResult;
  plugins: MatchingPlugin[];
  candidates: MatchingCandidate[];
  problems: MatchingProblem[];
}

export interface MatchingAutomaticResult {
  status: string;
  saved: number;
  error: string | null;
}

export interface SourceGroupFile {
  id: string;
  name: string;
  relativePath?: string;
  size: number;
  availability: string;
}

export interface SourceGroup {
  sourceId: string;
  error: string | null;
  files: SourceGroupFile[];
}

export interface SourceFileList {
  items: SourceFile[];
}

export interface Item {
  id: string;
  libraryId: string;
  systemIdentifier: string;
  title: string;
  md5: string | null;
  crc: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ItemList {
  items: Item[];
  nextCursor: string | null;
}

export interface ItemDraft {
  libraryId: string;
  systemIdentifier: string;
  title: string;
  md5?: string | null;
  crc?: string | null;
}

export interface ItemPatch {
  title?: string;
  md5?: string | null;
  crc?: string | null;
}

export interface Asset {
  id: string;
  itemId: string;
  kind: string;
  displayName: string;
  relativePath: string;
  sha256: string;
  size: number;
  md5: string | null;
  crc: string | null;
  shareable: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  conflictOf?: string | null;
}

export interface ManifestFile {
  id: string;
  kind: string;
  relativePath: string;
  sha256: string;
  md5: string | null;
  crc: string | null;
  size: number;
  required: boolean;
  contentPath: string;
  conflictOf?: string | null;
}

export interface Manifest {
  version: number;
  itemId: string;
  revision: number;
  files: ManifestFile[];
}

export interface UploadSession {
  id: string;
  received: number;
  state: string;
}

export interface UploadComplete {
  itemId: string;
  kind: string;
  displayName: string;
  relativePath: string;
  baseRevision: number;
}

export interface ChangeEvent {
  cursor: number;
  entityType: string;
  entityId: string;
  op: string;
  libraryId: string | null;
  itemId: string | null;
  sensitive: boolean;
  recordedAt: string;
}

export interface ChangeList {
  changes: ChangeEvent[];
  nextCursor: string;
}

export interface BootstrapRequest {
  token: string;
  username: string;
  password: string;
}

export interface LocalSignInRequest {
  key: string;
}

export interface LoginRequest {
  username: string;
  password: string;
  rememberMe?: boolean;
}

export interface SessionResponse {
  token: string;
  tokenType: string;
  userId: string;
  expiresAt: string;
}

export interface UserDraft {
  username: string;
  password: string;
}

export interface User {
  id: string;
  username: string;
  isOwner: boolean;
  createdAt: string;
}

export interface MemberDraft {
  role: string;
}

export interface ItemAccessDraft {
  permission: string;
}

export interface GuestGrantDraft {
  libraryId: string;
  itemId?: string | null;
  capabilities: string[];
  expiresInSeconds: number;
}

export interface GuestGrantCreated {
  id: string;
  token: string;
  expiresAt: string;
}

export interface LibraryMember {
  userId: string;
  role: string;
}

export interface LibraryMemberList {
  items: LibraryMember[];
}

export interface DeviceToken {
  id: string;
  name: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface DeviceTokenList {
  items: DeviceToken[];
}

export interface DevicePairingDraft {
  name: string;
}

export interface DevicePairingChallenge {
  id: string;
  pin: string;
  secret: string;
  expiresInSeconds: number;
}

export interface DevicePairingPIN {
  pin: string;
}

export interface DevicePairingCandidate {
  id: string;
  name: string;
}

export interface DevicePairingApproval {
  id: string;
  pin: string;
}

export interface DevicePairingApproved {
  approved: boolean;
}

export interface DevicePairingRedemption {
  id: string;
  secret: string;
}

export interface DevicePairingInvitation {
  id: string;
  pin: string;
  expiresInSeconds: number;
}

export interface DevicePairingInvitationClaim {
  id: string;
  pin: string;
  name: string;
}

export interface DevicePairingRequest {
  id: string;
  secret: string;
  expiresInSeconds: number;
}

export interface DevicePairingPending {
  id: string;
  name: string;
  approved: boolean;
  expiresAt: string;
}

export interface DevicePairingRequestList {
  items: DevicePairingPending[];
}

export interface DevicePairingCompletion {
  id: string;
  secret: string;
  pin: string;
}

export interface DeviceTokenDraft {
  name: string;
  scopes: string[];
  expiresInSeconds?: number | null;
}

export interface DeviceTokenCreated {
  id: string;
  token: string;
  scopes: string[];
}

export interface AuditEvent {
  id: number;
  at: string;
  actorId: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
}

export interface AuditList {
  events: AuditEvent[];
}

export interface VirtualEntry {
  entryId: string;
  path: string;
  compressedSize: number;
  uncompressedSize: number;
  method: string;
  crc?: string | null;
}

export interface VirtualEntryList {
  supported: boolean;
  entries: string[];
  format?: string | null;
  items?: VirtualEntry[];
}

export interface AccessPolicy {
  mode: string;
  subnets: string[];
  applies: boolean;
  trusted: boolean;
  manages: boolean;
}

export interface GuestGrant {
  id: string;
  libraryId: string;
  itemId?: string | null;
  capabilities: string[];
  expiresAt: string;
  createdAt: string;
  revokedAt?: string | null;
  createdBy?: string;
}

export interface GuestGrantList {
  items: GuestGrant[];
}

export interface RootLibraryAssignment {
  libraryId: string;
}

export interface LibraryBrowseEntry {
  entityType: string;
  id: string;
  name: string;
  libraryId: string | null;
  systemId: string | null;
  canUpload: boolean;
  canAdopt: boolean;
  item?: Item;
  asset?: Asset;
  source?: SourceFile;
  parentItem?: Item;
  previewAsset?: Asset;
  romDownload?: RomDownloadSummary;
  lastPlayedAt?: string;
  playCount?: number;
  isFavorite?: boolean;
  rating?: number;
  secondsPlayed?: number;
}

export interface PlayRecordRequest {
  sourceId?: string;
  itemId?: string;
}

export interface IcloudStatus {
  connected: boolean;
  container: string;
  preview?: IcloudPreview;
  import?: IcloudImport;
  reader?: IcloudReader;
}

export interface IcloudReader {
  offered: boolean;
  state: string;
  lastSeenAt: string | null;
}

export interface IcloudSourceChoice {
  source?: string;
}

export interface IcloudReaderTicket {
  ticket: string;
  idleSeconds: number;
}

export interface IcloudReaderWork {
  work: string;
  saves?: IcloudReaderFetch[];
}

export interface IcloudReaderFetch {
  requestId: string;
  recordName: string;
  file?: string;
}

export interface IcloudReaderAccount {
  state: string;
}

export interface IcloudReaderListing {
  saves: IcloudReaderSaveDescription[];
  done: boolean;
  games?: IcloudReaderGameDescription[];
}

export interface IcloudReaderGameDescription {
  gameId: string;
  systemIdentifier?: string | null;
  filename?: string | null;
  size?: number | null;
  title?: string | null;
  lastPlayedAt?: string | null;
  playCount?: number | null;
  secondsPlayed?: number | null;
  recordName?: string | null;
  changeTag?: string | null;
  description?: string | null;
  developer?: string | null;
  publisher?: string | null;
  year?: string | null;
  genre?: string | null;
  region?: string | null;
  language?: string | null;
  isFavorite?: boolean | null;
  rating?: number | null;
  publishDate?: string | null;
  referenceURL?: string | null;
  releaseId?: string | null;
  systemShortName?: string | null;
  hasCustomCover?: boolean | null;
}

export interface IcloudReaderSaveDescription {
  recordName: string;
  changeTag: string;
  gameId: string;
  filename: string;
  systemIdentifier?: string | null;
  coreIdentifier?: string | null;
  size: number;
  device?: string | null;
  modifiedAt?: string | null;
}

export interface IcloudReaderFailure {
  reason: string;
}

export interface IcloudSignIn {
  signInUrl: string;
}

export interface IcloudConnect {
  webAuthToken: string;
}

export interface IcloudRecordSummary {
  recordType: string;
  recordName: string;
  gameId: string;
  label: string;
}

export interface IcloudRecordPage {
  records: IcloudRecordSummary[];
  total: number;
}

export interface IcloudPreview {
  checkedAt: string;
  source?: string;
  saves: number;
  bytes: number;
  games: number;
  gamesHere: number;
  ready: number;
  alreadyHere: number;
  recordsSnapshot?: string;
  preferenceGames?: number;
  playedGames?: number;
  detailsToBring?: number;
  coversToBring?: number;
  unmatched: IcloudUnmatchedGame[];
}

export interface IcloudUnmatchedGame {
  gameId: string;
  title?: string | null;
  systemIdentifier: string | null;
  saves: number;
}

export interface IcloudImport {
  state: string;
  source?: string;
  total: number;
  processed: number;
  imported: number;
  skipped: number;
  failed: number;
  playsUpdated?: number;
  detailsUpdated?: number;
  coversUpdated?: number;
  startedAt: string;
  finishedAt: string | null;
  message: string | null;
}

export interface GameSourceLink {
  itemId?: string | null;
  title?: string;
}

export interface GameRomCopy {
  id: string;
  kind: string;
  name: string;
  format: string;
  sizeBytes: number;
  contentPath: string;
  availability: string;
  medium: string;
  grouped: boolean;
}

export interface GameRomCopies {
  systemId: string;
  items: GameRomCopy[];
}

export interface SystemRomFormats {
  systemId: string;
  formats: string[];
}

export interface GameRomPreferences {
  systems: SystemRomFormats[];
  maxBytes?: number;
  allowDiscBundles?: boolean;
}

export interface GameRomSelection {
  systemId: string;
  copy?: GameRomCopy;
}

export interface RomDownloadSummary {
  romFileCount: number;
  requiresSystemFiles: boolean;
  filename?: string;
  sizeBytes?: number;
  linkedSource?: LinkedRomDownloadSummary;
}

export interface LinkedRomDownloadSummary {
  filename: string;
  grouped: boolean;
  sizeBytes?: number;
}

export interface CompanionList {
  supportedKinds: string[];
  items: GameCompanion[];
}

export interface GameCompanion {
  id: string;
  kind: string;
  required: boolean;
  filename: string;
  sizeBytes: number;
  sha256: string;
  contentPath: string;
  format?: string;
  base?: CompanionBase;
}

export interface CompanionBase {
  crc32: string;
  sizeBytes: number;
}

export interface LibraryBrowsePage {
  items: LibraryBrowseEntry[];
  systemCounts?: SystemCount[];
  nextCursor: string | null;
}

export interface LibrarySnapshot {
  version: string;
  libraryId: string | null;
  category: string;
  itemCount: number;
  systemCounts: SystemCount[];
  items: LibraryBrowseEntry[];
}

export interface SystemCount {
  systemId: string;
  count: number;
}

export interface ContentRootSummary {
  root: ContentRoot;
  indexedFileCount: number;
  scanState: string;
  lastScanAt: string | null;
  lastCheckAt: string | null;
  online: boolean | null;
  medium: string | null;
}

export interface ContentRootSummaryList {
  items: ContentRootSummary[];
}

export interface LibraryJobScope {
  rootId?: string;
  libraryId?: string;
  unassigned?: boolean;
}

export interface LibraryJobDraft {
  kind: string;
  rootId?: string;
  libraryId?: string;
  unassigned?: boolean;
  options?: MatchingOptions;
}

export interface LibraryJob {
  id: string;
  kind: string;
  scope: LibraryJobScope;
  options: MatchingOptions;
  state: string;
  total: number;
  processed: number;
  saved: number;
  review: number;
  unmatched: number;
  failed: number;
  skipped: number;
  currentSourceId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  interruptedCount: number;
  providerFailures?: number;
}

export interface LibraryOverview {
  automaticMatching: boolean;
  folders: LibraryOverviewFolder[];
}

export interface LibraryOverviewFolder {
  rootId: string;
  label: string;
  libraryId: string | null;
  games: number;
  withDetails: number;
  withCover: number;
  unavailable: number;
  automatic: Record<string, unknown>;
}

export interface LibraryJobResponse {
  job: LibraryJob;
  reused?: boolean;
}

export interface LibraryJobList {
  jobs: LibraryJob[];
  nextCursor: string | null;
}

export interface LibraryJobItem {
  sourceId: string;
  source?: SourceFile;
  status: string;
  saved: number;
  suggestions: number;
  error: string | null;
}

export interface LibraryJobItemList {
  items: LibraryJobItem[];
  nextCursor: string | null;
}

export interface WorkflowScope {
  libraryId?: string;
  rootId?: string;
  sourceIds?: string[];
  unassigned?: boolean;
}

export interface WorkflowOptions {
  online: boolean;
  checksum: boolean;
  shareImages: boolean;
  providerIds?: string[];
  reasonerConnectionId?: string;
  coverInspectorConnectionId?: string;
}

export interface WorkflowRunDraft {
  workflowId: string;
  workflowDigest: string;
  hostId: string;
  scope: WorkflowScope;
  options: WorkflowOptions;
}

export interface WorkflowRun {
  workflowId: string;
  workflowDigest: string;
  hostId: string;
  scope: WorkflowScope;
  options: WorkflowOptions;
  id: string;
  actorId: string;
  state: string;
  revision: number;
  total: number;
  processed: number;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}

export interface PluginConfiguration {
  id: string;
  digest: string;
  enabled: boolean;
}

export interface ManagedWorkflowPlugin {
  id: string;
  name: string;
  version: string;
  digest: string;
  kind: string;
  enabled: boolean;
}

export interface DefaultPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
}

export interface PluginManagement {
  available: boolean;
  hostId: string | null;
  running: boolean;
  error: string | null;
  items: ManagedWorkflowPlugin[];
  defaults: DefaultPlugin[];
}

export interface WorkflowPackageSummary {
  id: string;
  name: string;
  version: string;
  digest: string;
  kind: string;
}

export interface WorkflowAdvertisement {
  packages: WorkflowPackageSummary[];
}

export interface WorkflowDecision {
  decision: string;
}

export interface WorkflowFindingResponse {
  finding: WorkflowFinding;
}

export interface InvestigatorDraft {
  libraryIds: string[];
  operations: string[];
  ttlSeconds: number;
}

export interface InvestigatorCredential {
  id: string;
  libraryIds: string[];
  operations: string[];
  expiresAt: string;
}

export interface InvestigatorCreated {
  credential: InvestigatorCredential;
  token: string;
}

export interface InvestigatorList {
  items: InvestigatorCredential[];
}

export interface InvestigatorLibrary {
  id: string;
  name: string;
}

export interface InvestigatorLibraryList {
  items: InvestigatorLibrary[];
}

export interface InvestigatorSource {
  id: string;
  name: string;
  systemId: string | null;
}

export interface InvestigatorSourcePage {
  items: InvestigatorSource[];
  nextCursor: string | null;
}

export interface InvestigatorRunDraft {
  libraryId: string;
  sourceIds: string[];
}

export interface InvestigatorRun {
  id: string;
  state: string;
  createdAt: string;
  updatedAt: string;
}

export interface InvestigatorRunResponse {
  run: InvestigatorRun;
}

export interface InvestigatorFinding {
  id: string;
  sourceId: string;
  kind: string;
  evidenceIds: string[];
  dismissed: boolean;
  reason: string;
}

export interface InvestigatorProposal {
  id: string;
  sourceId: string;
  findingId: string;
  version: number;
  digest: string;
  action: string;
  evidenceClass?: string;
}

export interface InvestigatorFindingPage {
  items: InvestigatorFinding[];
  nextCursor: string | null;
}

export interface InvestigatorProposalPage {
  items: InvestigatorProposal[];
  nextCursor: string | null;
}

export interface InvestigatorSuggestion {
  sourceId: string;
  kind: string;
  reason: string;
  candidateIds: string[];
  evidenceIds: string[];
}

export interface InvestigatorSuggestionResponse {
  findings: InvestigatorFinding[];
  proposals: InvestigatorProposal[];
}

export interface InvestigatorJobCount {
  kind: string;
  state: string;
  count: number;
}

export interface InvestigatorDiagnostics {
  workflowHostRecentlySeen: boolean;
  jobs: InvestigatorJobCount[];
}

export interface WorkflowHost {
  packages?: WorkflowPackageSummary[];
  lastSeenAt?: string | null;
  id: string;
  ownerId: string;
  name: string;
  enrolled: boolean;
  revokedAt: string | null;
  createdAt: string;
}

export interface WorkflowHostResponse {
  host: WorkflowHost;
}

export interface WorkflowLease {
  runId: string;
  hostId: string;
  fence: number;
  expiresAt: string;
  publicationSequence?: number;
  checkpointRef?: string | null;
}

export interface WorkflowSourceSnapshot {
  sourceId: string;
  indexValidator: string;
  selectionRevision: number;
  state: string;
  outputJson?: string;
}

export interface WorkflowPublication {
  sequence: number;
  checkpointRef: string;
  completedSourceIds: string[];
  state?: string;
  sourceOutputs?: WorkflowSourceOutput[];
}

export interface WorkflowFindingDraft {
  sourceId: string;
  kind: string;
  ruleVersion: string;
  currentValueDigest: string;
  evidenceDigest: string;
  reason: string;
  evidenceIds: string[];
}

export interface WorkflowFinding {
  sourceId: string;
  kind: string;
  ruleVersion: string;
  currentValueDigest: string;
  evidenceDigest: string;
  reason: string;
  evidenceIds: string[];
  id: string;
  runId: string;
  fingerprint: string;
  dismissed: boolean;
}

export interface WorkflowEvidence {
  id: string;
  runId: string;
  sourceId: string;
  kind: string;
  sourceValidator: string;
  providerId: string | null;
  payloadJson: string;
}

export interface CleanupChange {
  action: string;
  candidateId: string;
  artifactId: string | null;
  snapshotJson: string;
}

export interface WorkflowProposal {
  sourceName?: string;
  evidenceClass?: string;
  id: string;
  version: number;
  runId: string;
  findingId: string;
  sourceId: string;
  sourceValidator: string;
  selectionRevision: number;
  currentValueDigest: string;
  change: CleanupChange;
  evidenceIds: string[];
  reason: string;
  digest: string;
}

export interface WorkflowArtifact {
  id: string;
  runId: string;
  sourceId: string;
  sha256: string;
  size: number;
  contentType: string;
  width: number;
  height: number;
  attributionJson: string;
  expiresAt: string | null;
}

export interface WorkflowApproval {
  id: string;
  runId: string;
  actorId: string;
  runRevision: number;
  proposalVersionsJson: string;
  digest: string;
  createdAt: string;
}

export interface WorkflowApplication {
  id: string;
  approvalId: string;
  sourceId: string;
  status: string;
  beforeRevision: number;
  afterRevision: number;
  resultJson: string;
  undoExpiresAt: string;
}

export interface WorkflowRunList {
  items: WorkflowRun[];
  nextCursor: string | null;
}

export interface WorkflowFindingList {
  items: WorkflowFinding[];
  nextCursor: string | null;
}

export interface WorkflowProposalList {
  findings?: WorkflowFinding[];
  items: WorkflowProposal[];
  nextCursor: string | null;
}

export interface WorkflowSourceSnapshotList {
  items: WorkflowSourceSnapshot[];
  nextCursor: string | null;
}

export interface WorkflowHostDraft {
  name: string;
}

export interface WorkflowHostList {
  items: WorkflowHost[];
}

export interface WorkflowHostCreated {
  host: WorkflowHost;
  enrollmentToken: string;
}

export interface WorkflowEnrollmentDraft {
  enrollmentToken: string;
}

export interface WorkflowHostEnrolled {
  host: WorkflowHost;
  token: string;
}

export interface WorkflowRunResponse {
  run: WorkflowRun;
}

export interface WorkflowClaimDraft {
  waitMs?: number;
}

export interface WorkflowClaimResponse {
  lease?: WorkflowLease;
  run?: WorkflowRun;
}

export interface WorkflowHeartbeatDraft {
  lease: WorkflowLease;
}

export interface WorkflowPublishDraft {
  lease: WorkflowLease;
  publication: WorkflowPublication;
}

export interface WorkflowInterruptDraft {
  lease: WorkflowLease;
  recoveryRequired: boolean;
}

export interface WorkflowSelectionSummary {
  id: string;
  kind: string;
  title: string;
  systemId: string | null;
  artworkRole: string | null;
  contentAvailable: boolean;
  identityConflict: boolean;
}

export interface WorkflowSourceFacts {
  sourceId: string;
  name: string;
  systemId: string | null;
  sourceValidator: string;
  selectionRevision: number;
  currentValueDigest: string;
  selected: WorkflowSelectionSummary[];
  evidenceIds: string[];
}

export interface WorkflowCatalogCandidate {
  id: string;
  kind: string;
  title: string;
  systemId: string | null;
  artworkRole: string | null;
  providerId: string;
  evidenceClass: string;
  identityConflict: boolean;
  agreesWithSelection: boolean;
  evidenceIds: string[];
}

export interface WorkflowCatalogProblem {
  providerId: string;
  code: string;
}

export interface WorkflowCatalogResult {
  facts: WorkflowSourceFacts;
  candidates: WorkflowCatalogCandidate[];
  problems: WorkflowCatalogProblem[];
  supportedIdentity: boolean;
}

export interface WorkflowObservation {
  sourceId: string;
  kind: string;
  reason: string;
  evidenceIds: string[];
  candidateIds: string[];
}

export interface WorkflowSuggestionsDraft {
  sourceId: string;
  observations: WorkflowObservation[];
  proposals?: WorkflowProposalSuggestion[];
}

export interface WorkflowSuggestionResponse {
  findings: WorkflowFinding[];
  proposals?: WorkflowProposal[];
}

export interface WorkflowSourceOutput {
  sourceId: string;
  outputJson: string;
}

export interface WorkflowProposalSuggestion {
  sourceId: string;
  findingId: string;
  action: string;
  candidateId: string;
  evidenceIds: string[];
  reason: string;
}

export interface WorkflowArtifactResponse {
  artifact: WorkflowArtifact;
}

export interface WorkflowEvidenceResponse {
  evidence: WorkflowEvidence;
}

export interface WorkflowProposalVersion {
  id: string;
  version: number;
  digest: string;
}

export interface WorkflowApprovalDraft {
  runRevision: number;
  proposals: WorkflowProposalVersion[];
}

export interface WorkflowApplicationDraft {
  applicationId: string;
}

export interface WorkflowApprovalResponse {
  approval: WorkflowApproval;
}

export interface WorkflowApplicationResponse {
  application: WorkflowApplication;
}

export interface WorkflowApplicationBatchResponse {
  applications: WorkflowApplication[];
}

export interface WorkflowApplicationList {
  items: WorkflowApplication[];
  nextCursor: string | null;
}
