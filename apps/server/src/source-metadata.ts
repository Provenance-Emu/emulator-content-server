import { stat } from 'node:fs/promises';

/** Metadata only: never open a cloud placeholder to calculate a content hash. */
export async function sourceMetadata(
  path: string,
  id: string,
  now = BigInt(Date.now()) * 1_000_000n,
) {
  const info = await stat(path, { bigint: true });
  if (!info.isFile()) throw new Error('Source is not a regular file');
  return {
    size: Number(info.size),
    modifiedAt: info.mtime.toISOString(),
    // Notices any change to the file, for matching and approvals. Downloads use downloadEtag.
    etag: `W/"source-${id}-${info.size}-${info.mtimeNs}-${info.ctimeNs}-${info.dev}-${info.ino}"`,
    downloadEtag: downloadEtag(id, info.size, info.mtimeNs, now),
  };
}

/** How long a file must sit unchanged before its size and time are trusted to name its bytes. */
export const SETTLED_NS = 2_000_000_000n;

/**
 * The validator a download resumes with. A settled file is named by its size and modification
 * time to the nanosecond, as web servers do for static files, so a client that lost the
 * connection asks only for the missing bytes. It leaves out the inode, device and change time:
 * those move when a disk is mounted again or a tag is added, and the bytes have not. A file
 * changed in the last two seconds may still be written, so it keeps a weak tag that never
 * resumes. Only a file rewritten to the same size with its old time restored would pass as unchanged.
 */
export function downloadEtag(
  id: string,
  size: bigint,
  mtimeNs: bigint,
  now = BigInt(Date.now()) * 1_000_000n,
): string {
  const tag = `source-${id}-${size}-${mtimeNs}`;
  return now - mtimeNs >= SETTLED_NS ? `"${tag}"` : `W/"${tag}"`;
}
