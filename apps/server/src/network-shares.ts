import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DomainError } from '@ecs/domain';

/** A share exactly as the owner named it, with nothing secret in it. */
export interface ShareAddress {
  host: string;
  port: number | null;
  share: string;
  /** Folders inside the share, already checked for `.` and `..`. */
  folders: string[];
}

export interface SavedShare {
  id: string;
  address: string;
  username: string | null;
  password: string | null;
  /** The folder that was added to the library: the mount point plus any folders inside it. */
  path: string;
  rootId: string | null;
  createdAt: string;
}

export interface NetworkShareView {
  id: string;
  address: string;
  username: string | null;
  path: string;
  rootId: string | null;
  state: 'connected' | 'offline';
  problem?: string;
  createdAt: string;
}

export type MountResult = { mountPoint: string } | { problem: string };
/** Connects a share and says where it appeared. Never throws for an unreachable share. */
export type ShareMounter = (
  address: ShareAddress,
  username: string | null,
  password: string | null,
  signal?: AbortSignal,
) => Promise<MountResult>;

/** Line breaks and other control characters have no place in an address or a sign-in. */
const control = {
  test: (value: string) =>
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    }),
};
const invalid = (detail: string) => new DomainError('invalid-body', 400, detail);

/**
 * Reads `smb://host/share/folder`, `//host/share` or `\\host\share`. A name or password
 * inside the address is refused so that one never lands in a list, a log or the catalog.
 */
export function parseShareAddress(input: string): ShareAddress {
  let text = input.trim();
  if (!text || text.length > 1024 || control.test(text))
    throw invalid('Enter the share as smb://computer/share');
  if (text.startsWith('\\\\')) text = text.replaceAll('\\', '/');
  if (/^smb:\/\//i.test(text)) text = text.slice(4);
  if (!text.startsWith('//')) throw invalid('Enter the share as smb://computer/share');
  const [authority = '', ...rest] = text.slice(2).split('/');
  if (authority.includes('@'))
    throw invalid('Leave the name and password out of the address and type them below');
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?$/.exec(
    authority,
  );
  if (!match?.[1]) throw invalid('That computer name is not valid');
  const port = match[2] === undefined ? null : Number(match[2]);
  if (port !== null && (port < 1 || port > 65535)) throw invalid('That port is not valid');
  let parts: string[];
  try {
    parts = rest.filter((part) => part !== '').map((part) => decodeURIComponent(part));
  } catch {
    throw invalid('That share address is not valid');
  }
  const [share, ...folders] = parts;
  if (!share) throw invalid('Add the share name after the computer: smb://computer/share');
  for (const part of parts)
    if (
      part === '.' ||
      part === '..' ||
      part.length > 255 ||
      control.test(part) ||
      /[/\\:]/.test(part)
    )
      throw invalid('That share address is not valid');
  return { host: match[1].toLowerCase(), port, share, folders };
}

export function shareUrl(address: ShareAddress, includeFolders = true): string {
  const parts = [address.share, ...(includeFolders ? address.folders : [])];
  return `smb://${address.host}${address.port === null ? '' : `:${address.port}`}/${parts
    .map(encodeURIComponent)
    .join('/')}`;
}

/** Whether this server can connect shares itself. Only macOS can without administrator rights. */
export function networkSharesSupported(platform = process.platform): boolean {
  return platform === 'darwin';
}

const appleScriptText = (value: string) =>
  `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/**
 * The script macOS runs to connect a share. It travels on standard input, never as an
 * argument, because every user on the computer can read another process's arguments.
 * Naming a user always, `guest` when there is none, keeps macOS from opening a sign-in
 * window nobody is there to answer.
 */
export function mountScript(
  address: ShareAddress,
  username: string | null,
  password: string | null,
): string {
  for (const value of [username ?? '', password ?? ''])
    if (control.test(value) || value.length > 512)
      throw invalid('That name or password cannot be used');
  return [
    'try',
    `  set volumeRef to mount volume ${appleScriptText(shareUrl(address, false))} as user name ${appleScriptText(username ?? 'guest')} with password ${appleScriptText(password ?? '')}`,
    '  return "ECS-MOUNTED " & POSIX path of (volumeRef as alias)',
    'on error number errorNumber',
    '  return "ECS-FAILED " & errorNumber',
    'end try',
    '',
  ].join('\n');
}

export function mountProblem(code: number | null): string {
  // -5045/-5023/-128 and EAUTH (80): the share answered and refused the sign-in.
  if (code !== null && [-5045, -5023, -5000, -128, 80, 13].includes(code))
    return 'The share did not accept that name and password.';
  if (code !== null && [-5019, -43, 2].includes(code))
    return 'That computer has no share with that name.';
  return 'Could not reach that share. Check the address and that the computer is on.';
}

export const macMounter: ShareMounter = (address, username, password, signal) =>
  new Promise((resolve) => {
    let script: string;
    try {
      script = mountScript(address, username, password);
    } catch {
      resolve({ problem: 'That name or password cannot be used.' });
      return;
    }
    const child = execFile(
      '/usr/bin/osascript',
      ['-'],
      { timeout: 45_000, maxBuffer: 64 * 1024, ...(signal ? { signal } : {}) },
      (error, stdout) => {
        const mounted = /^ECS-MOUNTED (\/.+?)\/?\s*$/m.exec(String(stdout));
        if (!error && mounted?.[1]) return resolve({ mountPoint: mounted[1] });
        const failed = /^ECS-FAILED (-?\d+)/m.exec(String(stdout));
        resolve({ problem: mountProblem(failed?.[1] ? Number(failed[1]) : null) });
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(script);
  });

async function reachable(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Saved shares and their sign-ins. They live in one owner-only file beside the catalog
 * and not inside it, so a copy of the catalog carries no password.
 */
export class NetworkShares {
  private shares: SavedShare[] = [];
  private readonly problems = new Map<string, string>();
  private loaded?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private attempt?: Promise<void>;
  private closed = false;
  private readonly stopping = new AbortController();

  constructor(
    private readonly dataDir: string,
    private readonly mounter: ShareMounter = macMounter,
    readonly supported = networkSharesSupported(),
  ) {}

  private get file(): string {
    return join(this.dataDir, 'network-shares.json');
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      let text: string;
      try {
        const info = await lstat(this.file);
        if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Invalid share file');
        // Repair a file that was copied or restored with wider permissions.
        if (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
          await chmod(this.file, 0o600);
        text = await readFile(this.file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      let value: { shares?: unknown };
      try {
        value = JSON.parse(text) as { shares?: unknown };
      } catch {
        // A parser's own message quotes the text it choked on, and this text holds passwords.
        throw new Error('Invalid share file');
      }
      if (!value || !Array.isArray(value.shares)) throw new Error('Invalid share file');
      this.shares = value.shares.filter(
        (share): share is SavedShare =>
          typeof share === 'object' &&
          share !== null &&
          typeof (share as SavedShare).id === 'string' &&
          typeof (share as SavedShare).address === 'string' &&
          typeof (share as SavedShare).path === 'string',
      );
    })();
    return this.loaded;
  }

  private save(): Promise<void> {
    const next = this.writing.then(async () => {
      const pending = join(this.dataDir, `.network-shares-${randomUUID()}`);
      try {
        await writeFile(pending, JSON.stringify({ shares: this.shares }), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
        await rename(pending, this.file);
      } finally {
        await rm(pending, { force: true });
      }
    });
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async view(share: SavedShare): Promise<NetworkShareView> {
    const connected = await reachable(share.path);
    if (connected) this.problems.delete(share.id);
    const problem = this.problems.get(share.id);
    return {
      id: share.id,
      address: share.address,
      username: share.username,
      path: share.path,
      rootId: share.rootId,
      state: connected ? 'connected' : 'offline',
      ...(!connected && problem ? { problem } : {}),
      createdAt: share.createdAt,
    };
  }

  async list(): Promise<NetworkShareView[]> {
    await this.load();
    return Promise.all(this.shares.map((share) => this.view(share)));
  }

  /** Connects a share that is not saved yet and says which folder to add. */
  async connectNew(
    addressText: string,
    username: string | null,
    password: string | null,
  ): Promise<{ address: ShareAddress; path: string }> {
    if (!this.supported)
      throw new DomainError(
        'conflict',
        409,
        'This server cannot connect shares itself. Connect the share on the server computer, then add its folder.',
      );
    await this.load();
    const address = parseShareAddress(addressText);
    if (this.shares.some((share) => share.address === shareUrl(address)))
      throw new DomainError('conflict', 409, 'That share is already saved');
    // macOS names a connected share's folder after the share alone. Two computers with a
    // share of the same name would trade places depending on which answered first, and
    // one folder's games would be read as the other's.
    if (
      this.shares.some((share) => {
        try {
          const saved = parseShareAddress(share.address);
          return (
            saved.share.toLowerCase() === address.share.toLowerCase() &&
            (saved.host !== address.host || saved.port !== address.port)
          );
        } catch {
          return false;
        }
      })
    )
      throw new DomainError(
        'conflict',
        409,
        'Another saved share has the same name. Rename one of the shares on its computer, then add it.',
      );
    const result = await this.mounter(address, username, password, this.stopping.signal);
    if ('problem' in result) throw new DomainError('share-unreachable', 422, result.problem);
    const path = join(result.mountPoint, ...address.folders);
    if (!(await reachable(path)))
      throw new DomainError('share-unreachable', 422, 'The share has no folder with that name.');
    return { address, path };
  }

  async remember(input: {
    address: ShareAddress;
    username: string | null;
    password: string | null;
    path: string;
    rootId: string;
  }): Promise<NetworkShareView> {
    const share: SavedShare = {
      id: randomUUID(),
      address: shareUrl(input.address),
      username: input.username,
      password: input.password,
      path: input.path,
      rootId: input.rootId,
      createdAt: new Date().toISOString(),
    };
    this.shares.push(share);
    try {
      await this.save();
    } catch (error) {
      this.shares = this.shares.filter((saved) => saved !== share);
      throw error;
    }
    return this.view(share);
  }

  private async reconnect(share: SavedShare): Promise<void> {
    if (await reachable(share.path)) return;
    let address: ShareAddress;
    try {
      address = parseShareAddress(share.address);
    } catch {
      this.problems.set(
        share.id,
        'The saved address is not valid. Remove this share and add it again.',
      );
      return;
    }
    const result = await this.mounter(
      address,
      share.username,
      share.password,
      this.stopping.signal,
    );
    if ('problem' in result) {
      this.problems.set(share.id, result.problem);
      return;
    }
    const path = join(result.mountPoint, ...address.folders);
    // The library knows this folder by its place. A share that came back somewhere else
    // (another volume already had its name) must not be read as if it were the same folder.
    if (path !== share.path)
      this.problems.set(
        share.id,
        'The share connected in a different place. Disconnect it on the server computer and try again.',
      );
    else if (await reachable(path)) this.problems.delete(share.id);
    else this.problems.set(share.id, 'The share has no folder with that name.');
  }

  async connect(id: string): Promise<NetworkShareView> {
    await this.load();
    const share = this.shares.find((saved) => saved.id === id);
    if (!share) throw new DomainError('not-found', 404, 'Network share not found');
    if (this.supported) await this.reconnect(share);
    return this.view(share);
  }

  async forget(id: string): Promise<void> {
    await this.load();
    const before = this.shares;
    if (!before.some((share) => share.id === id))
      throw new DomainError('not-found', 404, 'Network share not found');
    this.shares = before.filter((share) => share.id !== id);
    try {
      await this.save();
    } catch (error) {
      this.shares = before;
      throw error;
    }
    this.problems.delete(id);
  }

  /** Reconnects every saved share now, then again whenever one has dropped. */
  start(intervalMs = 60_000): Promise<void> {
    if (!this.supported || this.closed) return Promise.resolve();
    const pass = () => {
      this.attempt ??= this.load()
        .then(async () => {
          for (const share of [...this.shares]) {
            if (this.closed) return;
            await this.reconnect(share);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          this.attempt = undefined;
        });
      return this.attempt;
    };
    this.timer ??= setInterval(() => void pass(), intervalMs);
    this.timer.unref();
    return pass();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    // A share that is not answering would otherwise hold the server open until it gives up.
    this.stopping.abort();
    await this.attempt;
    await this.writing;
  }
}
