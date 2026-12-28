import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { issueToken } from '@ecs/auth';
import { openServer } from '../src/index.js';
import {
  mountProblem,
  mountScript,
  NetworkShares,
  networkSharesSupported,
  parseShareAddress,
  type ShareMounter,
  shareUrl,
} from '../src/network-shares.js';

test('a share address is read without ever carrying a name or password', () => {
  assert.deepEqual(parseShareAddress(' smb://NAS.local/Games/Nintendo%2064/ '), {
    host: 'nas.local',
    port: null,
    share: 'Games',
    folders: ['Nintendo 64'],
  });
  assert.deepEqual(parseShareAddress('\\\\nas\\roms\\gba'), {
    host: 'nas',
    port: null,
    share: 'roms',
    folders: ['gba'],
  });
  assert.equal(
    shareUrl(parseShareAddress('//192.168.1.4:4450/My Games')),
    'smb://192.168.1.4:4450/My%20Games',
  );
  for (const refused of [
    'smb://player:secret@nas/games',
    'smb://player@nas/games',
    'smb://nas',
    'smb://nas/games/../other',
    'smb://nas/games/%2e%2e/other',
    'smb://nas/a%2Fb',
    'smb://na s/games',
    'https://nas/games',
    'smb://nas/games\n"quit',
    '',
  ])
    assert.throws(() => parseShareAddress(refused), { code: 'invalid-body' }, refused);
});

test('the connect script quotes every value and never opens a sign-in window', () => {
  const address = parseShareAddress('smb://nas.local/Games');
  const script = mountScript(address, 'pla"yer', 'p\\a"ss');
  assert.match(
    script,
    /mount volume "smb:\/\/nas\.local\/Games" as user name "pla\\"yer" with password "p\\\\a\\"ss"/,
  );
  assert.match(mountScript(address, null, null), /as user name "guest" with password ""/);
  assert.throws(() => mountScript(address, 'player', 'line\nbreak'), { code: 'invalid-body' });
  assert.match(mountProblem(-5045), /name and password/);
  assert.match(mountProblem(null), /Could not reach/);
  assert.equal(networkSharesSupported('darwin'), true);
  assert.equal(networkSharesSupported('linux'), false);
});

async function ownerServer(base: string, mounter: ShareMounter, supported = true) {
  const dataDir = join(base, 'content-data');
  const server = await openServer({ dataDir, networkShares: { mounter, supported } });
  const bootstrap = issueToken();
  server.catalog.saveBootstrapHash(bootstrap.hash);
  const owner = await server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/bootstrap',
    payload: { token: bootstrap.token, username: 'owner', password: 'correct-horse' },
  });
  assert.equal(owner.statusCode, 201);
  return {
    server,
    dataDir,
    auth: { authorization: `Bearer ${(owner.json() as { token: string }).token}` },
  };
}

test('the owner adds a share as a folder; its sign-in stays in one owner-only file', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ecs-shares-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const volume = join(base, 'Volumes', 'Games');
  const calls: Array<[string, string | null, string | null]> = [];
  let reachable = true;
  const mounter: ShareMounter = async (address, username, password) => {
    calls.push([shareUrl(address), username, password]);
    if (password === 'wrong')
      return { problem: 'The share did not accept that name and password.' };
    if (!reachable) return { problem: 'Could not reach that share.' };
    await mkdir(join(volume, 'nes'), { recursive: true });
    return { mountPoint: volume };
  };
  const { server, dataDir, auth } = await ownerServer(base, mounter);
  t.after(() => server.close());
  const post = (payload: Record<string, unknown>, headers: Record<string, string> = auth) =>
    server.app.inject({ method: 'POST', url: '/api/v1/network-shares', headers, payload });

  const capabilities = await server.app.inject({ method: 'GET', url: '/api/v1/capabilities' });
  assert.equal(
    (capabilities.json() as { features: { networkShares?: boolean } }).features.networkShares,
    true,
  );
  const stranger = await server.app.inject({
    method: 'POST',
    url: '/api/v1/network-shares',
    remoteAddress: '203.0.113.9',
    payload: { address: 'smb://nas.local/Games' },
  });
  assert.equal(stranger.statusCode, 401);
  assert.equal(calls.length, 0, 'nothing is connected before the owner is known');

  const refused = await post({
    address: 'smb://nas.local/Games',
    username: 'player',
    password: 'wrong',
  });
  assert.equal(refused.statusCode, 422);
  assert.match(refused.body, /did not accept/);
  assert.doesNotMatch(refused.body, /wrong/);
  await assert.rejects(
    stat(join(dataDir, 'network-shares.json')),
    'nothing is saved for a failed share',
  );
  assert.equal(
    (await post({ address: 'smb://nas.local/Games', password: 'secret-pass' })).statusCode,
    400,
  );
  assert.equal(
    (await post({ address: 'smb://player:secret-pass@nas.local/Games' })).statusCode,
    400,
  );

  const created = await post({
    address: 'smb://nas.local/Games/nes',
    username: 'player',
    password: 'secret-pass',
    watch: true,
  });
  assert.equal(created.statusCode, 201, created.body);
  const share = created.json() as { id: string; rootId: string; path: string; state: string };
  assert.doesNotMatch(created.body, /secret-pass/);
  assert.equal(share.path, join(volume, 'nes'));
  assert.equal(share.state, 'connected');
  const roots = (
    await server.app.inject({ method: 'GET', url: '/api/v1/roots', headers: auth })
  ).json() as { items: Array<{ id: string; path: string; label: string }> };
  assert.deepEqual(roots.items, [
    { ...roots.items[0], id: share.rootId, path: join(volume, 'nes'), label: 'Games' },
  ]);
  assert.equal((await post({ address: 'smb://NAS.local/Games/nes' })).statusCode, 409);

  const file = join(dataDir, 'network-shares.json');
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.match(await readFile(file, 'utf8'), /secret-pass/);
  const listed = await server.app.inject({
    method: 'GET',
    url: '/api/v1/network-shares',
    headers: auth,
  });
  assert.doesNotMatch(listed.body, /secret-pass/);
  assert.equal((listed.json() as { items: unknown[] }).items.length, 1);

  // The NAS goes away: the share is offline, and says why once a reconnect fails.
  await rename(volume, `${volume}-gone`);
  reachable = false;
  const offline = await server.app.inject({
    method: 'POST',
    url: `/api/v1/network-shares/${share.id}/connect`,
    headers: auth,
  });
  assert.deepEqual(
    [(offline.json() as { state: string }).state, (offline.json() as { problem: string }).problem],
    ['offline', 'Could not reach that share.'],
  );
  reachable = true;
  const back = await server.app.inject({
    method: 'POST',
    url: `/api/v1/network-shares/${share.id}/connect`,
    headers: auth,
  });
  assert.equal((back.json() as { state: string }).state, 'connected');
  assert.equal((back.json() as { problem?: string }).problem, undefined);
  assert.deepEqual(calls.at(-1), ['smb://nas.local/Games/nes', 'player', 'secret-pass']);

  // Forgetting the share removes the sign-in and leaves the folder in the library.
  const forgotten = await server.app.inject({
    method: 'DELETE',
    url: `/api/v1/network-shares/${share.id}`,
    headers: auth,
  });
  assert.equal(forgotten.statusCode, 204);
  assert.doesNotMatch(await readFile(file, 'utf8'), /secret-pass/);
  const after = await server.app.inject({ method: 'GET', url: '/api/v1/roots', headers: auth });
  assert.equal((after.json() as { items: unknown[] }).items.length, 1);

  // Adding it again, which is how a password is changed, saves the new sign-in against
  // the folder that is already there instead of refusing or adding a second folder.
  const again = await post({
    address: 'smb://nas.local/Games/nes',
    username: 'player',
    password: 'new-pass',
  });
  assert.equal(again.statusCode, 201);
  assert.equal((again.json() as { rootId: string }).rootId, share.rootId);
  const rootsAgain = await server.app.inject({
    method: 'GET',
    url: '/api/v1/roots',
    headers: auth,
  });
  assert.equal((rootsAgain.json() as { items: unknown[] }).items.length, 1);
  assert.match(await readFile(file, 'utf8'), /new-pass/);

  // Another computer's share of the same name would take the same place on this one.
  const twin = await post({ address: 'smb://other-nas/games' });
  assert.equal(twin.statusCode, 409);
  assert.match((twin.json() as { detail: string }).detail, /same name/);
});

test('a damaged share file never has its text repeated in an error', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ecs-shares-bad-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  await writeFile(join(base, 'network-shares.json'), '{"shares":[{"password":"generated-secret"', {
    mode: 0o600,
  });
  const shares = new NetworkShares(base, async () => ({ problem: 'unused' }), true);
  await assert.rejects(shares.list(), (error: Error) => {
    assert.equal(error.message, 'Invalid share file');
    assert.doesNotMatch(`${error.stack} ${String(error.cause)}`, /generated-secret/);
    return true;
  });
});

test('stopping the server does not wait for a share that is not answering', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ecs-shares-stop-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  let hang = false;
  const mounter: ShareMounter = (_address, _username, _password, signal) =>
    hang
      ? new Promise((resolve) =>
          signal?.addEventListener('abort', () => resolve({ problem: 'stopped' })),
        )
      : mkdir(join(base, 'Games'), { recursive: true }).then(() => ({
          mountPoint: join(base, 'Games'),
        }));
  const shares = new NetworkShares(base, mounter, true);
  const connected = await shares.connectNew('smb://nas/Games', null, null);
  await shares.remember({ ...connected, username: null, password: null, rootId: 'root' });
  await rm(join(base, 'Games'), { recursive: true });
  hang = true;
  void shares.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await shares.close();
});

test('saved shares are reconnected when the server starts', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ecs-shares-boot-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const volume = join(base, 'Volumes', 'Games');
  let mounts = 0;
  const mounter: ShareMounter = async () => {
    mounts += 1;
    await mkdir(volume, { recursive: true });
    return { mountPoint: volume };
  };
  const first = new NetworkShares(base, mounter, true);
  const connected = await first.connectNew('smb://nas/Games', null, null);
  await first.remember({ ...connected, username: null, password: null, rootId: 'root' });
  await first.close();
  await rm(volume, { recursive: true });

  const restarted = new NetworkShares(base, mounter, true);
  t.after(() => restarted.close());
  await restarted.start(3_600_000);
  assert.equal(mounts, 2);
  assert.equal((await restarted.list())[0]?.state, 'connected');
  await restarted.start(3_600_000);
  assert.equal(mounts, 2, 'a share that is still connected is left alone');
});

test('a server that cannot connect shares says so and offers nothing', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ecs-shares-off-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const { server, auth } = await ownerServer(
    base,
    async () => {
      throw new Error('must not be called');
    },
    false,
  );
  t.after(() => server.close());
  const capabilities = await server.app.inject({ method: 'GET', url: '/api/v1/capabilities' });
  assert.equal(
    (capabilities.json() as { features: { networkShares?: boolean } }).features.networkShares,
    undefined,
  );
  const refused = await server.app.inject({
    method: 'POST',
    url: '/api/v1/network-shares',
    headers: auth,
    payload: { address: 'smb://nas/Games' },
  });
  assert.equal(refused.statusCode, 409);
});
