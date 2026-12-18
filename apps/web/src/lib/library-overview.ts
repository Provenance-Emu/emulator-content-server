import type { LibraryOverviewFolder } from '@ecs/client';

export interface OverviewTotals {
  games: number;
  withDetails: number;
  withCover: number;
  unavailable: number;
}

export function overviewTotals(folders: LibraryOverviewFolder[]): OverviewTotals {
  const totals = { games: 0, withDetails: 0, withCover: 0, unavailable: 0 };
  for (const folder of folders) {
    totals.games += folder.games;
    totals.withDetails += folder.withDetails;
    totals.withCover += folder.withCover;
    totals.unavailable += folder.unavailable;
  }
  return totals;
}

/** Games in a folder that still lack details or a cover; the larger gap, since one game can lack both. */
export function missingCount(folder: LibraryOverviewFolder): number {
  return Math.max(0, folder.games - Math.min(folder.withDetails, folder.withCover));
}

/** One plain sentence for what the server did on its own, so a quiet folder is never ambiguous. */
export function automaticText(
  enabled: boolean,
  folder: LibraryOverviewFolder,
  runningIn?: string,
): string {
  if (!folder.games) return 'No indexed games yet.';
  if (!enabled) return 'Automatic lookup is off.';
  const missing = missingCount(folder);
  if (!missing) return 'All games have details and a cover.';
  const { state, jobState, processed, total, providerFailures, failed, unmatched, review } =
    folder.automatic;
  if (jobState === 'running')
    return `Looking up details and covers · ${processed} of ${total} checked.`;
  if (jobState === 'interrupted' || jobState === 'failed')
    return 'Lookup stopped. Open activity to see what happened.';
  if (jobState === 'queued' || state === 'waiting') {
    // A waiting folder still holds its previous lookup's total, so only a queued job's is shown.
    const games =
      jobState === 'queued' && total
        ? ` for ${total.toLocaleString()} ${total === 1 ? 'game' : 'games'}`
        : '';
    return runningIn
      ? `Lookup queued${games}. Starts after ${runningIn} finishes.`
      : `Lookup queued${games}.`;
  }
  if (typeof providerFailures === 'number' && providerFailures > 0)
    return `Catalog lookups failed for ${providerFailures.toLocaleString()} games in the last batch.`;
  if (typeof failed === 'number' && failed > 0)
    return 'Some lookups failed. Open activity to retry.';
  if (typeof review === 'number' && review > 0) return 'Some matches need review.';
  if (typeof unmatched === 'number' && unmatched > 0)
    return 'Some games had no match in the last batch.';
  switch (state) {
    case 'unchanged':
      return 'Waiting for new file or game information, or a scheduled retry.';
    case 'queued':
      return 'Open activity for lookup results.';
    default:
      return 'Details or covers are missing.';
  }
}

export type StatusTone = 'neutral' | 'active' | 'attention' | 'positive' | 'danger';
export interface FolderStatus {
  label: string;
  tone: StatusTone;
}
interface FolderScan {
  online: boolean | null;
  scanState: string;
  lastScanAt: string | null;
}

/**
 * The lookup the owner should review: one the server interrupted, or the latest when it failed or
 * shows as interrupted. A failed lookup is not counted as interrupted, and a lookup paused by a
 * storage failure shows as interrupted before the server can record it, so all three count here.
 */
export function stoppedLookupId(folder: LibraryOverviewFolder): string | undefined {
  const { stoppedJobId, jobId, jobState } = folder.automatic;
  if (typeof stoppedJobId === 'string') return stoppedJobId;
  if ((jobState === 'failed' || jobState === 'interrupted') && typeof jobId === 'string')
    return jobId;
  return undefined;
}

/** The latest lookup when it left matches to review, whether or not a stopped one leads the row. */
export function matchesLookupId(folder: LibraryOverviewFolder): string | undefined {
  const { jobId, review } = folder.automatic;
  if (typeof review === 'number' && review > 0 && typeof jobId === 'string') return jobId;
  return undefined;
}

/**
 * The lookup whose results the row's Review opens: a stopped one first, otherwise the latest
 * lookup when it left matches to review. Undefined when there is nothing to open.
 */
export function reviewLookupId(folder: LibraryOverviewFolder): string | undefined {
  return stoppedLookupId(folder) ?? matchesLookupId(folder);
}

/** When a folder's files were last checked: month and day, with the year when it isn't this one. */
export function checkedDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  return date.toLocaleDateString(undefined, options);
}

export type FolderAction = 'review' | 'scan' | 'match';
export interface FolderActions {
  /** The one button the row shows. */
  primary: FolderAction;
  /** The other work the row offers, in its More menu. */
  more: FolderAction[];
}

/**
 * Which work a folder's row leads with. A failed file check comes first, since its status asks to
 * check files again; a stopped lookup or matches to review next; then missing details. Nothing that applies is dropped:
 * whatever is not the lead goes in the More menu.
 */
export function folderActions(
  folder: LibraryOverviewFolder,
  scan: Pick<FolderScan, 'scanState'> | undefined,
): FolderActions {
  const review = reviewLookupId(folder) !== undefined;
  const missing = missingCount(folder) > 0;
  const primary: FolderAction =
    scan?.scanState === 'failed' ? 'scan' : review ? 'review' : missing ? 'match' : 'scan';
  const offered: Record<FolderAction, boolean> = { review, scan: true, match: missing };
  const more = (['review', 'scan', 'match'] as const).filter(
    (action) => action !== primary && offered[action],
  );
  return { primary, more };
}

/** One short state for a folder's row, most urgent first; the sentence beside it says the rest. */
export function folderStatus(
  enabled: boolean,
  folder: LibraryOverviewFolder,
  scan: FolderScan | undefined,
): FolderStatus {
  const { jobState, state, review } = folder.automatic;
  if (scan?.online === false) return { label: 'Offline', tone: 'danger' };
  if (scan?.scanState === 'failed') return { label: 'Check stopped', tone: 'danger' };
  if (scan?.scanState === 'pending') return { label: 'Checking', tone: 'active' };
  if (jobState === 'running') return { label: 'Looking up', tone: 'active' };
  if (stoppedLookupId(folder) !== undefined || (typeof review === 'number' && review > 0))
    return { label: 'Needs review', tone: 'attention' };
  if (scan && !scan.lastScanAt) return { label: 'Not checked', tone: 'neutral' };
  // Checked, and nothing indexed: nothing is missing, but nothing is up to date either.
  if (!folder.games) return { label: 'No games', tone: 'neutral' };
  if (!missingCount(folder)) return { label: 'Up to date', tone: 'positive' };
  if (enabled && (jobState === 'queued' || state === 'waiting'))
    return { label: 'Queued', tone: 'neutral' };
  return { label: 'Missing details', tone: 'neutral' };
}

/** Whole percent of `part` in `total`, capped at 100. */
export function coverage(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.floor((part / total) * 100));
}

const ICLOUD_SEPARATOR = '~';

/** The non-empty parts after `iCloud` in an app container's label, or null for any other label. */
function iCloudParts(label: string): string[] | null {
  const [first, ...rest] = label.split(ICLOUD_SEPARATOR);
  if (first !== 'iCloud' || rest.length < 2) return null;
  const parts = rest.filter((part) => part.length > 0);
  return parts.length ? parts : null;
}

/** An app container named by its last `depth` parts; the full label once that would show them all. */
function shortName(label: string, depth: number): string {
  const parts = iCloudParts(label);
  if (!parts || depth >= parts.length) return label;
  return `iCloud › ${parts.slice(-depth).join(' › ')}`;
}

/**
 * An app's iCloud container shows as `iCloud~com~maker~App`; name it by the app instead.
 * Anything else is left exactly as the owner named it, and a name is never empty.
 */
export function folderName(label: string): string {
  return shortName(label, 1);
}

/**
 * Names for folders shown together, in the same order. Each keeps its short name unless another
 * folder would show the same one; those show more of their label until they differ, and the full
 * label when nothing shorter does.
 */
export function folderNames(labels: readonly string[]): string[] {
  const names = labels.map((label) => shortName(label, 1));
  const deepest = Math.max(0, ...labels.map((label) => iCloudParts(label)?.length ?? 0));
  const colliding = () => {
    const seen = new Map<string, number>();
    for (const name of names) seen.set(name, (seen.get(name) ?? 0) + 1);
    return names.flatMap((name, index) => ((seen.get(name) ?? 0) > 1 ? [index] : []));
  };
  for (let depth = 2; depth <= deepest; depth += 1) {
    const clashes = colliding();
    if (!clashes.length) return names;
    for (const index of clashes) names[index] = shortName(labels[index] ?? '', depth);
  }
  for (const index of colliding()) names[index] = labels[index] ?? '';
  return names;
}

/** The folder whose lookup is running now, so a queued folder can say what it waits for. */
export function runningLookup(
  folders: LibraryOverviewFolder[],
  except: string,
): LibraryOverviewFolder | undefined {
  return folders.find(
    (folder) => folder.rootId !== except && folder.automatic.jobState === 'running',
  );
}

/** What the person can do about games that can't be read right now. */
export function unavailableText(count: number, online: boolean | null | undefined): string {
  const games = `${count.toLocaleString()} ${count === 1 ? 'game is' : 'games are'}`;
  return online === false
    ? `${games} on a drive that's offline. Connect it, then check files again.`
    : `${games} offline or not downloaded yet (for example, in iCloud). Download them, then check files again.`;
}
