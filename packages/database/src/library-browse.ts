import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  Actor,
  AssetRecord,
  ContentRootRecord,
  ItemRecord,
  SourceFileRecord,
} from '@ecs/domain';
import { DomainError } from '@ecs/domain';
import { sourceSystemSql, sourceTitleSql } from './source-matches.js';

export interface BrowsePosition {
  entityType: 'item' | 'asset' | 'source';
  id: string;
}
export interface BrowseSelection {
  actor: Actor;
  libraryId: string | null;
  category: 'games' | 'saves' | 'media' | 'system_files';
  rootId?: string | null;
  /** Null/omitted selects every system; 'unknown' selects uncategorized systems. */
  systemId?: string | null;
  systemIds?: string[];
  search?: string;
  lookup?: { md5?: string; names: string[] };
  sort: 'name_asc' | 'name_desc';
  limit: number;
  position?: BrowsePosition | null;
  includeRomDownload?: boolean;
  /** Only what this account has played, most recent first. One page, no cursor. */
  played?: 'recent';
  /** Every row in one page, for a whole-library snapshot. `limit` and `position` do not apply. */
  all?: boolean;
}
/** Plays kept for an account. Older ones fall off as new games are played. */
export const PLAY_HISTORY_LIMIT = 200;
interface RomDownloadSummary {
  romFileCount: number;
  requiresSystemFiles: boolean;
  filename?: string;
  sizeBytes?: number;
}
export type BrowseRecord =
  | {
      entityType: 'item';
      item: ItemRecord;
      previewAsset: AssetRecord | null;
      romDownload?: RomDownloadSummary;
    }
  | { entityType: 'asset'; asset: AssetRecord; item: ItemRecord }
  | { entityType: 'source'; source: SourceFileRecord };
export type PlayedRecord = BrowseRecord & {
  isFavorite?: boolean;
  rating?: number;
  playedAt?: string;
  playCount?: number;
  secondsPlayed?: number;
};

/** What an app that kept count knows about an account's time with a game. */
export interface PlayFacts {
  playCount?: number | null;
  secondsPlayed?: number | null;
}
export interface RootSummaryFilter {
  actor: Actor;
  libraryId?: string | null;
}
export interface ContentRootSummaryRecord extends ContentRootRecord {
  indexedFileCount: number;
  lastCheckedAt: string | null;
  availability: 'unknown' | 'online' | 'offline';
  medium: string | null;
  scanState: 'unknown' | 'pending' | 'completed' | 'failed';
  lastScanStartedAt: string | null;
  lastScanCompletedAt: string | null;
  scanError: string | null;
}

// SQL owns selection and pagination. Only the selected page is hydrated into domain records.

function projectionFor(input: BrowseSelection): { projection: string; params: SQLInputValue[] } {
  if (!input.all && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100))
    throw new DomainError('invalid-query', 400, 'Browse limit must be between 1 and 100');
  const actor = input.actor;
  const guest = actor.kind === 'guest';
  const read = guest ? actor.capabilities.includes('read') : actor.scopes.includes('read');
  const params: SQLInputValue[] = [
    input.libraryId,
    !guest && actor.isOwner ? 1 : 0,
    read ? 1 : 0,
    !guest && (actor.isOwner || actor.localTrust === true) ? 1 : 0,
    !guest ? actor.userId : null,
    guest ? 1 : 0,
    guest ? actor.libraryId : null,
    guest ? actor.itemId : null,
    guest && actor.capabilities.includes('share_restricted') ? 1 : 0,
    input.rootId ?? null,
    JSON.stringify(
      input.systemIds !== undefined ? input.systemIds : input.systemId ? [input.systemId] : [],
    ),
    `%${(input.search ?? '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\\%_]/g, '\\$&')}%`,
    input.lookup?.md5 ?? null,
    input.lookup ? JSON.stringify(input.lookup.names) : null,
  ];
  const kinds = {
    games: "'rom'",
    saves: "'battery_save','save_state'",
    media: "'artwork','screenshot'",
    system_files: "'bios','system_file'",
  }[input.category];
  if (!kinds || (input.sort !== 'name_asc' && input.sort !== 'name_desc')) {
    throw new DomainError('invalid-query', 400, 'Invalid browse selection');
  }
  const itemAccess = `c.can_read = 1 AND (
    (c.is_guest = 1 AND i.library_id = c.guest_library AND (c.guest_item IS NULL OR i.id = c.guest_item))
    OR (c.is_guest = 0 AND (c.see_all = 1
      OR EXISTS (SELECT 1 FROM memberships m WHERE m.library_id = i.library_id AND m.user_id = c.user_id)
      OR EXISTS (SELECT 1 FROM item_acl acl WHERE acl.item_id = i.id AND acl.user_id = c.user_id AND acl.permission = 'read'))))`;
  const assetAccess = (alias: string) =>
    `(c.is_guest = 0 OR c.restricted = 1 OR (${alias}.shareable = 1 AND ${alias}.kind NOT IN ('bios','system_file')))`;
  const system = (column: string) => `(json_array_length(c.system_ids) = 0 OR EXISTS (
    SELECT 1 FROM json_each(c.system_ids) selected WHERE selected.value = COALESCE(NULLIF(${column},''),'unknown')))`;
  const rootAccess = `c.guest_item IS NULL AND (c.see_all = 1 OR c.is_guest = 1 OR EXISTS
    (SELECT 1 FROM memberships m WHERE m.library_id = i.library_id AND m.user_id = c.user_id))`;
  const linkedSources = `SELECT 1 FROM game_source_copies g JOIN live_source_files f ON f.id = g.source_id
    JOIN content_roots fr ON fr.id = f.root_id WHERE g.item_id = i.id AND fr.library_id = i.library_id
    AND f.kind = 'rom' AND f.group_anchor IS NULL`;
  const projection = `WITH c AS (SELECT ? AS library_id, ? AS is_owner, ? AS can_read,
    ? AS see_all, ? AS user_id, ? AS is_guest, ? AS guest_library, ? AS guest_item,
    ? AS restricted, ? AS root_id, ? AS system_ids, ? AS search, ? AS md5, ? AS names),
  eligible AS (
    SELECT 'item' AS entity_type, i.id, ecs_browse_fold(i.title) AS folded_name, COALESCE(NULLIF(i.system_identifier,''),'unknown') AS system_id,
      (SELECT p.id FROM assets p WHERE p.item_id = i.id AND p.deleted_at IS NULL
       AND p.kind = 'artwork' AND ${assetAccess('p')} ORDER BY p.id LIMIT 1) AS preview_id
    FROM items i JOIN libraries l ON l.id = i.library_id CROSS JOIN c
    WHERE ${input.category === 'games' ? '1' : '0'} = 1
      AND i.library_id = c.library_id AND l.deleted_at IS NULL AND i.deleted_at IS NULL
      AND c.root_id IS NULL AND ${itemAccess} AND ${system('i.system_identifier')}
      AND (c.names IS NULL OR lower(i.md5) = c.md5 OR
        ecs_recovery_name(i.title) IN (SELECT value FROM json_each(c.names)))
      AND (c.search='%%' OR ecs_browse_fold(i.title) LIKE c.search ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM assets n WHERE n.item_id = i.id AND n.deleted_at IS NULL
          AND n.kind = 'rom' AND ${assetAccess('n')}
          AND ecs_browse_fold(n.display_name) LIKE c.search ESCAPE '\\')
        OR (${rootAccess} AND EXISTS (${linkedSources}
          AND ecs_browse_fold(f.display_name) LIKE c.search ESCAPE '\\')))
      AND (EXISTS (SELECT 1 FROM assets r WHERE r.item_id = i.id AND r.deleted_at IS NULL
        AND r.kind = 'rom' AND ${assetAccess('r')})
        OR (${rootAccess} AND EXISTS (${linkedSources}))
        OR NOT EXISTS (SELECT 1 FROM assets a WHERE a.item_id = i.id AND a.deleted_at IS NULL))
    UNION ALL
    SELECT 'asset', a.id, ecs_browse_fold(a.display_name), COALESCE(NULLIF(i.system_identifier,''),'unknown'), NULL
    FROM assets a JOIN items i ON i.id = a.item_id JOIN libraries l ON l.id = i.library_id CROSS JOIN c
    WHERE ${input.category === 'games' ? '0' : '1'} = 1
      AND i.library_id = c.library_id AND l.deleted_at IS NULL AND i.deleted_at IS NULL AND a.deleted_at IS NULL
      AND c.root_id IS NULL AND ${itemAccess} AND ${assetAccess('a')} AND a.kind IN (${kinds})
      AND ${system('i.system_identifier')} AND (c.search='%%' OR ecs_browse_fold(a.display_name) LIKE c.search ESCAPE '\\')
    UNION ALL
    SELECT 'source', s.id, ecs_browse_fold(${sourceTitleSql}), COALESCE(NULLIF(${sourceSystemSql},''),'unknown'), NULL
    FROM live_source_files s JOIN content_roots r ON r.id = s.root_id CROSS JOIN c
    WHERE c.can_read = 1 AND (c.root_id IS NULL OR s.root_id = c.root_id)
      AND ((r.library_id = c.library_id AND EXISTS (SELECT 1 FROM libraries l WHERE l.id = r.library_id AND l.deleted_at IS NULL))
        OR (c.library_id IS NULL AND r.library_id IS NULL AND c.is_owner = 1))
      AND ((c.is_guest = 0 AND (c.see_all = 1 OR EXISTS (SELECT 1 FROM memberships m WHERE m.library_id = r.library_id AND m.user_id = c.user_id)))
        OR (c.is_guest = 1 AND r.library_id = c.guest_library AND c.guest_item IS NULL))
      AND (c.is_guest = 0 OR c.restricted = 1 OR s.kind NOT IN ('bios','system_file'))
      AND ${
        input.category === 'games'
          ? `s.group_anchor IS NULL AND (c.root_id IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM game_source_copies g JOIN items i ON i.id = g.item_id
        WHERE g.source_id = s.id AND i.deleted_at IS NULL AND i.library_id = r.library_id
        AND ${system('i.system_identifier')}))`
          : '1'
      }
      AND s.kind IN (${kinds}) AND ${system(sourceSystemSql)}
      AND (c.names IS NULL OR
        ecs_recovery_name(${sourceTitleSql}) IN (SELECT value FROM json_each(c.names)))
      -- A matched game is listed under its title, so its file name is searched as well:
      -- that is how someone finds every .chd, or a game by the name it has on disk.
      AND (c.search='%%' OR ecs_browse_fold(${sourceTitleSql}) LIKE c.search ESCAPE '\\'
        OR ecs_browse_fold(s.display_name) LIKE c.search ESCAPE '\\')
  )`;
  return { projection, params };
}
export function browseSystemCounts(
  db: DatabaseSync,
  input: BrowseSelection,
  items: PlayedRecord[],
): { systemId: string; count: number }[] {
  // An unfiltered games snapshot already contains every eligible game. Counting it
  // avoids repeating the ACL checks and metadata lookups over the entire library.
  if (
    input.all &&
    input.category === 'games' &&
    !input.played &&
    !(input.systemIds?.length ?? input.systemId)
  ) {
    const counts = new Map<string, number>();
    for (const row of items) {
      const system =
        (row.entityType === 'source' ? row.source.systemId : row.item.systemIdentifier) ||
        'unknown';
      counts.set(system, (counts.get(system) ?? 0) + 1);
    }
    return [...counts.keys()]
      .sort()
      .map((systemId) => ({ systemId, count: counts.get(systemId) ?? 0 }));
  }
  const { projection, params } = projectionFor({
    ...input,
    category: 'games',
    systemId: null,
    systemIds: [],
  });
  const rows = db
    .prepare(
      `${projection} SELECT system_id AS systemId, COUNT(*) AS count FROM eligible GROUP BY system_id ORDER BY system_id`,
    )
    .all(...params) as { systemId: string; count: number }[];
  return rows.map((row) => ({ systemId: row.systemId, count: row.count }));
}
// One account's history, keyed the way rows are listed: a file played before it was joined to a
// game counts for that game. Takes the user id twice.
const playedSql = `SELECT entity_type, entity_id AS id, played_at, play_count, seconds_played
    FROM play_history WHERE user_id = ?
    UNION ALL
    SELECT 'item', g.item_id, p.played_at, p.play_count, p.seconds_played FROM play_history p
    JOIN game_source_copies g ON g.source_id = p.entity_id
    WHERE p.user_id = ? AND p.entity_type = 'source'`;

/** Everything one account's history knows, by `entityType` and id, for hydrating many rows at once. */
export function browsePlays(
  db: DatabaseSync,
  userId: string,
): Map<string, { played_at: string; play_count: number | null; seconds_played: number | null }> {
  const rows = db
    .prepare(`SELECT entity_type, id, MAX(played_at) AS played_at, MAX(play_count) AS play_count,
      MAX(seconds_played) AS seconds_played FROM (${playedSql}) GROUP BY entity_type, id`)
    .all(userId, userId) as Array<{
    entity_type: string;
    id: string;
    played_at: string;
    play_count: number | null;
    seconds_played: number | null;
  }>;
  return new Map(rows.map(({ entity_type, id, ...facts }) => [`${entity_type}:${id}`, facts]));
}

export function browseKeys(
  db: DatabaseSync,
  input: BrowseSelection,
): {
  entity_type: BrowsePosition['entityType'];
  id: string;
  preview_id: string | null;
  played_at?: string;
  play_count?: number | null;
  seconds_played?: number | null;
}[] {
  const { projection, params } = projectionFor(input);
  if (input.played) {
    // The same projection as any page decides what may be listed; the history only orders it.
    const user = input.actor.kind === 'user' ? input.actor.userId : null;
    return db
      .prepare(`${projection}, played AS (${playedSql})
      SELECT e.entity_type, e.id, e.preview_id, MAX(p.played_at) AS played_at,
        MAX(p.play_count) AS play_count, MAX(p.seconds_played) AS seconds_played
      FROM played p JOIN eligible e ON e.entity_type = p.entity_type AND e.id = p.id
      GROUP BY e.entity_type, e.id ORDER BY played_at DESC, e.id LIMIT ?`)
      .all(...params, user, user, input.limit) as Array<{
      entity_type: BrowsePosition['entityType'];
      id: string;
      preview_id: string | null;
      played_at: string;
      play_count: number | null;
      seconds_played: number | null;
    }>;
  }
  // Both anchor and page use the same projection so revoked access or changed filters
  // cannot retain a formerly readable name in a keyset comparison.
  const direction = input.sort === 'name_desc' ? 'DESC' : 'ASC';
  const comparison = input.sort === 'name_desc' ? '<' : '>';
  let after = '';
  if (input.position && !input.all) {
    const anchor = db
      .prepare(`${projection} SELECT folded_name FROM eligible WHERE entity_type = ? AND id = ?`)
      .get(...params, input.position.entityType, input.position.id) as
      | { folded_name: string }
      | undefined;
    if (!anchor)
      throw new DomainError('invalid-cursor', 400, 'This page has changed. Refresh the library.');
    after = `WHERE (folded_name, entity_type, id) ${comparison} (?, ?, ?)`;
    params.push(anchor.folded_name, input.position.entityType, input.position.id);
  }
  return (
    db
      .prepare(`${projection} SELECT entity_type, id, preview_id FROM eligible ${after}
    ORDER BY folded_name ${direction}, entity_type ${direction}, id ${direction} LIMIT ?`)
      // SQLite reads a negative limit as no limit.
      .all(...params, input.all ? -1 : input.limit + 1) as Array<{
      entity_type: BrowsePosition['entityType'];
      id: string;
      preview_id: string | null;
    }>
  );
}

export function browseRomDownloads(
  db: DatabaseSync,
  input: BrowseSelection,
  itemIds: string[],
): Map<string, RomDownloadSummary> {
  const summaries = new Map<string, RomDownloadSummary>(
    itemIds.map((id) => [id, { romFileCount: 0, requiresSystemFiles: false }]),
  );
  if (itemIds.length === 0) return summaries;
  const restrictedGuest =
    input.actor.kind === 'guest' && !input.actor.capabilities.includes('share_restricted');
  const rows = db
    .prepare(`
    SELECT item_id, SUM(kind = 'rom') AS rom_count,
      MAX(CASE WHEN kind = 'rom' THEN relative_path END) AS filename,
      MAX(CASE WHEN kind = 'rom' THEN size END) AS size_bytes,
      MAX(kind <> 'rom') AS requires_system_files
    FROM assets
    WHERE item_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
      AND kind IN ('rom', 'bios', 'system_file')
      AND (? = 0 OR (kind = 'rom' AND shareable = 1))
    GROUP BY item_id`)
    .all(JSON.stringify(itemIds), Number(restrictedGuest)) as {
    item_id: string;
    rom_count: number;
    filename: string | null;
    size_bytes: number | null;
    requires_system_files: number;
  }[];
  for (const row of rows)
    summaries.set(row.item_id, {
      romFileCount: row.rom_count,
      requiresSystemFiles: Boolean(row.requires_system_files),
      ...(row.rom_count === 1 && row.filename !== null && row.size_bytes !== null
        ? { filename: row.filename.split('/').at(-1), sizeBytes: row.size_bytes }
        : {}),
    });
  return summaries;
}

/**
 * Notes that an account started a game. The game must be one the account can list right now, by
 * the same projection a page uses, so nothing is recorded about a game it cannot see. Returns
 * false when it is not available.
 */
export function recordPlay(
  db: DatabaseSync,
  actor: Actor,
  target: { entityType: 'item' | 'source'; id: string },
  playedAt: string,
  facts: PlayFacts = {},
): boolean {
  if (actor.kind !== 'user') return false;
  let { entityType, id } = target;
  let libraryId: string | null;
  if (entityType === 'source') {
    const source = db
      .prepare(`SELECT r.library_id AS library_id,
        (SELECT g.item_id FROM game_source_copies g JOIN items i ON i.id = g.item_id
         WHERE g.source_id = s.id AND i.deleted_at IS NULL AND i.library_id = r.library_id) AS item_id
        FROM live_source_files s JOIN content_roots r ON r.id = s.root_id WHERE s.id = ?`)
      .get(id) as { library_id: string | null; item_id: string | null } | undefined;
    if (!source) return false;
    libraryId = source.library_id;
    // A file that belongs to a game is listed as that game.
    if (source.item_id) {
      entityType = 'item';
      id = source.item_id;
    }
  } else {
    const item = db
      .prepare('SELECT library_id FROM items WHERE id = ? AND deleted_at IS NULL')
      .get(id) as { library_id: string } | undefined;
    if (!item) return false;
    libraryId = item.library_id;
  }
  const { projection, params } = projectionFor({
    actor,
    libraryId,
    category: 'games',
    sort: 'name_asc',
    limit: 1,
  });
  const listed = db
    .prepare(`${projection} SELECT 1 FROM eligible WHERE entity_type = ? AND id = ? LIMIT 1`)
    .get(...params, entityType, id);
  if (!listed) return false;
  // Nothing here ever goes backwards: the later date and the larger counts are kept, so a
  // second import, or an older device's record, cannot undo what is already known.
  const whole = (value: number | null | undefined) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  db.prepare(`INSERT INTO play_history
      (user_id, entity_type, entity_id, played_at, play_count, seconds_played)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, entity_type, entity_id) DO UPDATE SET
      played_at = MAX(play_history.played_at, excluded.played_at),
      play_count = CASE WHEN excluded.play_count IS NULL THEN play_history.play_count
        ELSE MAX(COALESCE(play_history.play_count, 0), excluded.play_count) END,
      seconds_played = CASE WHEN excluded.seconds_played IS NULL THEN play_history.seconds_played
        ELSE MAX(COALESCE(play_history.seconds_played, 0), excluded.seconds_played) END`).run(
    actor.userId,
    entityType,
    id,
    playedAt,
    whole(facts.playCount),
    whole(facts.secondsPlayed),
  );
  db.prepare(`DELETE FROM play_history WHERE user_id = ? AND rowid NOT IN (
    SELECT rowid FROM play_history WHERE user_id = ? ORDER BY played_at DESC LIMIT ?)`).run(
    actor.userId,
    actor.userId,
    PLAY_HISTORY_LIMIT,
  );
  return true;
}
