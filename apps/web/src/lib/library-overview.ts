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
    const games = total ? ` for ${total.toLocaleString()} ${total === 1 ? 'game' : 'games'}` : '';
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

/** One short state for a folder's row, most urgent first; the sentence beside it says the rest. */
export function folderStatus(
  enabled: boolean,
  folder: LibraryOverviewFolder,
  scan: FolderScan | undefined,
): FolderStatus {
  const { jobState, state, stoppedJobId, review } = folder.automatic;
  if (scan?.online === false) return { label: 'Offline', tone: 'danger' };
  if (scan?.scanState === 'failed') return { label: 'Check stopped', tone: 'danger' };
  if (scan?.scanState === 'pending') return { label: 'Checking', tone: 'active' };
  if (jobState === 'running') return { label: 'Looking up', tone: 'active' };
  if (typeof stoppedJobId === 'string' || (typeof review === 'number' && review > 0))
    return { label: 'Needs review', tone: 'attention' };
  if (scan && !scan.lastScanAt) return { label: 'Not checked', tone: 'neutral' };
  if (folder.games && !missingCount(folder)) return { label: 'Up to date', tone: 'positive' };
  if (enabled && (jobState === 'queued' || state === 'waiting'))
    return { label: 'Queued', tone: 'neutral' };
  return { label: 'Missing details', tone: 'neutral' };
}

/** Whole percent of `part` in `total`, capped at 100. */
export function coverage(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.floor((part / total) * 100));
}

/**
 * An app's iCloud container shows as `iCloud~com~maker~App`; name it by the app instead.
 * Anything else is left exactly as the owner named it.
 */
export function folderName(label: string): string {
  const parts = label.split('~');
  if (parts[0] === 'iCloud' && parts.length >= 3) return `iCloud › ${parts.at(-1)}`;
  return label;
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
