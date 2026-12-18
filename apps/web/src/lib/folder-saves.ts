// Folder settings save as soon as a switch changes, and a dialog can close while its save is still
// on its way. Saves for one setting of one folder go out one at a time, in the order they were made,
// so an older save can't land after a newer one from a reopened dialog and overwrite it.
const pending = new Map<string, Promise<void>>();

/** Runs `write` once every earlier write for `key` has settled. */
export function inOrder<T>(key: string, write: () => Promise<T>): Promise<T> {
  const next = settled(key).then(write);
  const tail = next.then(
    () => {},
    () => {},
  );
  pending.set(key, tail);
  void tail.then(() => {
    if (pending.get(key) === tail) pending.delete(key);
  });
  return next;
}

/** Settles once every write already started for `key` has settled, so a read after it sees the newest one. */
export function settled(key: string): Promise<void> {
  return pending.get(key) ?? Promise.resolve();
}
