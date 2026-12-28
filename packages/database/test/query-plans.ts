import type { DatabaseSync } from 'node:sqlite';

/**
 * Runs `action` and returns every query-plan step it caused that reads file records
 * (`source_files` rows) other than one row by id, a covering index, or the index of
 * files that are still reachable. A folder check that only needs counts must not
 * touch the records themselves: on a large library that is thousands of disk pages.
 */
export function sourceRowReads<T>(
  db: DatabaseSync,
  action: () => T,
): { result: T; reads: string[] } {
  const statements: string[] = [];
  const prepare = db.prepare;
  db.prepare = function (this: DatabaseSync, sql: string) {
    statements.push(sql);
    return prepare.call(this, sql);
  } as typeof db.prepare;
  let result: T;
  try {
    result = action();
  } finally {
    db.prepare = prepare;
  }
  const reads: string[] = [];
  for (const sql of statements) {
    if (!/\bsource_files\b/.test(sql)) continue;
    const names = new Set(['source_files']);
    for (const match of sql.matchAll(/\b(?:live_)?source_files\s+(?:AS\s+)?(\w+)/gi)) {
      const alias = match[1];
      if (alias && !/^(WHERE|SET|ON|JOIN|LEFT|ORDER|GROUP|LIMIT)$/i.test(alias)) names.add(alias);
    }
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[];
    for (const { detail } of plan) {
      const step = /^(SCAN|SEARCH) (\w+)/.exec(detail);
      if (!step?.[2] || !names.has(step[2])) continue;
      if (/COVERING INDEX|source_files_root_live|\((id|rowid)=\?\)/.test(detail)) continue;
      reads.push(`${detail}  <=  ${sql.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }
  return { result, reads };
}

/**
 * Runs `action` and returns every statement it prepared that reads a saved file's bytes,
 * or the digest stored after them, from the `source_match_selections` rows themselves.
 * SQLite stores a row's columns in order, so reaching either one walks the whole saved
 * cover: megabytes per game, on the server's only thread. Listing and counting must take
 * the digest from `source_match_selections_digest` instead.
 */
export function savedFileReads<T>(
  db: DatabaseSync,
  action: () => T,
): { result: T; reads: string[] } {
  const statements: string[] = [];
  const prepare = db.prepare;
  db.prepare = function (this: DatabaseSync, sql: string) {
    statements.push(sql);
    return prepare.call(this, sql);
  } as typeof db.prepare;
  let result: T;
  try {
    result = action();
  } finally {
    db.prepare = prepare;
  }
  const table = db
    .prepare(
      `SELECT rootpage FROM sqlite_master WHERE type='table' AND name='source_match_selections'`,
    )
    .get() as { rootpage: number };
  const columns = db.prepare(`PRAGMA table_info(source_match_selections)`).all() as {
    cid: number;
    name: string;
  }[];
  const first = columns.find((column) => column.name === 'content')?.cid;
  if (first === undefined) throw new Error('source_match_selections has no content column');
  const reads: string[] = [];
  for (const sql of new Set(statements)) {
    if (!/\bsource_match_selections\b/.test(sql) || !/^\s*(SELECT|WITH)\b/i.test(sql)) continue;
    const program = db.prepare(`EXPLAIN ${sql}`).all() as {
      opcode: string;
      p1: number;
      p2: number;
    }[];
    const cursors = new Set(
      program
        .filter((step) => step.opcode === 'OpenRead' && step.p2 === table.rootpage)
        .map((step) => step.p1),
    );
    if (
      program.some((step) => step.opcode === 'Column' && cursors.has(step.p1) && step.p2 >= first)
    )
      reads.push(sql.replace(/\s+/g, ' ').slice(0, 160));
  }
  return { result, reads };
}
