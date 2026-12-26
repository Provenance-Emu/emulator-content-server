import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openServer } from '../src/index.js';
import { ensureLocalTls, permittedAddress } from '../src/local-tls.js';
import { cookieToken } from '../src/secure-access.js';
import { bindFailure, secureAddressNames } from '../src/secure-listener.js';

const names = { dns: ['localhost', 'studio.local'], ips: ['127.0.0.1', '::1', '192.168.1.50'] };

test('the local authority is name-constrained and the server certificate is reused until it must change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-tls-'));
  try {
    const now = new Date('2026-12-18T12:00:00Z');
    const first = await ensureLocalTls(dir, 'Den Server', names, now);
    const authority = new X509Certificate(first.authorityDer);
    assert.equal(authority.ca, true);
    assert.ok(authority.subject.includes('Den Server local authority'));
    const leaf = new X509Certificate(first.cert);
    assert.ok(leaf.checkIssued(authority));
    assert.ok(leaf.verify(authority.publicKey));
    assert.equal(leaf.checkHost('studio.local'), 'studio.local');
    assert.equal(leaf.checkIP('192.168.1.50'), '192.168.1.50');
    // Apple refuses server certificates valid for more than 825 days.
    const days = (Date.parse(leaf.validTo) - Date.parse(leaf.validFrom)) / 86_400_000;
    assert.ok(days <= 398, `leaf valid ${days} days`);
    assert.equal((await stat(join(dir, 'tls', 'authority-key.pem'))).mode & 0o777, 0o600);
    assert.equal((await stat(join(dir, 'tls', 'server-key.pem'))).mode & 0o777, 0o600);

    const again = await ensureLocalTls(dir, 'Den Server', names, now);
    assert.equal(again.cert, first.cert, 'same names keep the same certificate');
    const moved = await ensureLocalTls(
      dir,
      'Den Server',
      { ...names, ips: [...names.ips, '10.0.0.9'] },
      now,
    );
    assert.notEqual(moved.cert, first.cert, 'a new address gets a new certificate');
    assert.equal(
      moved.authorityFingerprint,
      first.authorityFingerprint,
      'the trusted authority stays',
    );
    const late = await ensureLocalTls(
      dir,
      'Den Server',
      { ...names, ips: [...names.ips, '10.0.0.9'] },
      new Date(Date.parse(leaf.validTo) - 86_400_000),
    );
    assert.notEqual(late.cert, moved.cert, 'renewed near expiry');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only home-network addresses go in the certificate', () => {
  for (const address of [
    '192.168.0.4',
    '10.1.2.3',
    '172.20.0.1',
    '100.100.1.1',
    'fd00::1',
    'fe80::1',
  ])
    assert.equal(permittedAddress(address), true, address);
  for (const address of ['8.8.8.8', '172.32.0.1', '2001:db8::1'])
    assert.equal(permittedAddress(address), false, address);
});

test('without a secure address the setup downloads are absent and nothing redirects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-secure-off-'));
  const server = await openServer({ dataDir: dir, loginLimit: 50 });
  try {
    const profile = await server.app.inject({
      method: 'GET',
      url: '/setup/secure-access.mobileconfig',
    });
    assert.equal(profile.statusCode, 404);
    assert.match(String(profile.headers['content-type']), /^application\/problem\+json/);
    const problem = profile.json();
    assert.equal(problem.type, 'urn:ecs:problem:not-found');
    assert.equal(problem.status, 404);
    assert.equal(problem.title, 'This server has no secure address');
    const certificate = await server.app.inject({ method: 'GET', url: '/setup/secure-access.cer' });
    assert.equal(certificate.statusCode, 404);
    assert.equal(certificate.json().type, 'urn:ecs:problem:not-found');
    const capabilities = await server.app.inject({ method: 'GET', url: '/api/v1/capabilities' });
    assert.equal(capabilities.json().secureAccess, undefined);
    const page = await server.app.inject({
      method: 'GET',
      url: '/ui/',
      remoteAddress: '192.168.1.20',
      headers: { host: 'studio.local:8473', accept: 'text/html', cookie: 'ecs-secure=1' },
    });
    assert.notEqual(page.statusCode, 307);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the secure address serves the same app and the plain port only redirects trusted browser pages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-secure-'));
  const server = await openServer({ dataDir: dir, loginLimit: 50 });
  try {
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    assert.equal(await server.holdSecureAddress({ host: '127.0.0.1', port: 0 }), true);
    const secure = server.secureAddress();
    assert.ok(secure);

    const capabilities = (
      await server.app.inject({ method: 'GET', url: '/api/v1/capabilities' })
    ).json();
    assert.equal(capabilities.secureAccess.port, secure.port);
    assert.deepEqual(capabilities.secureAccess.names, ['127.0.0.1']);
    assert.equal(capabilities.secureAccess.profilePath, '/setup/secure-access.mobileconfig');
    assert.match(capabilities.secureAccess.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

    const profile = await server.app.inject({
      method: 'GET',
      url: '/setup/secure-access.mobileconfig',
    });
    assert.equal(profile.statusCode, 200);
    assert.equal(profile.headers['content-type'], 'application/x-apple-aspen-config');
    assert.match(profile.body, /com\.apple\.security\.root/);
    const certificate = await server.app.inject({ method: 'GET', url: '/setup/secure-access.cer' });
    assert.equal(certificate.statusCode, 200);
    const authority = new X509Certificate(certificate.rawPayload);

    // Over TLS, trusting only the served authority, the whole application answers.
    const answer = await new Promise<{ status: number; cookie: string | undefined; body: string }>(
      (resolve, reject) => {
        const outgoing = httpsRequest(
          {
            host: '127.0.0.1',
            servername: 'localhost',
            port: secure.port,
            path: '/ui/',
            headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
            ca: authority.toString(),
          },
          (response) => {
            let body = '';
            response.on('data', (chunk) => {
              body += chunk;
            });
            response.on('end', () =>
              resolve({
                status: response.statusCode ?? 0,
                cookie: response.headers['set-cookie']?.[0],
                body,
              }),
            );
          },
        );
        outgoing.on('error', reject);
        outgoing.end();
      },
    );
    assert.notEqual(answer.status, 0);
    const token = cookieToken(capabilities.secureAccess.fingerprint);
    assert.match(token, /^[0-9a-f]{16}$/);
    assert.ok((answer.cookie ?? '').startsWith(`ecs-secure=${token};`));

    const page = (headers: Record<string, string>, remoteAddress = '192.168.1.20', url = '/ui/') =>
      server.app.inject({
        method: 'GET',
        url,
        remoteAddress,
        headers: { host: 'localhost:8473', accept: 'text/html', ...headers },
      });
    const cookie = `ecs-secure=${token}`;
    const moved = await page({ cookie });
    assert.equal(moved.statusCode, 307);
    assert.equal(moved.headers.location, `https://localhost:${secure.port}/ui/`);
    // Never a browser that has not opened the secure address yet.
    assert.notEqual((await page({})).statusCode, 307);
    // Never the server's own computer, which is already secure at http://localhost.
    assert.notEqual((await page({ cookie }, '127.0.0.1')).statusCode, 307);
    // Never a host name the certificate does not cover.
    assert.notEqual((await page({ cookie, host: 'elsewhere.example:8473' })).statusCode, 307);
    // Never a cookie set under an earlier authority.
    assert.notEqual((await page({ cookie: 'ecs-secure=1' })).statusCode, 307);
    assert.notEqual((await page({ cookie: 'ecs-secure=0123456789abcdef' })).statusCode, 307);
    // ?plain=1 stays on the plain address and clears the cookie.
    const plain = await page({ cookie }, '192.168.1.20', '/ui/?plain=1');
    assert.notEqual(plain.statusCode, 307);
    assert.match(String(plain.headers['set-cookie'] ?? ''), /^ecs-secure=; .*Max-Age=0/);
    // Never the API, whatever the client sends.
    assert.notEqual(
      (await page({ cookie }, '192.168.1.20', '/api/v1/capabilities')).statusCode,
      307,
    );
    // Never a script or image fetch from an older page.
    assert.notEqual((await page({ cookie, 'sec-fetch-mode': 'no-cors' })).statusCode, 307);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unusable stored authority is set aside, never overwritten, and a read error is not a first start', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-tls-'));
  try {
    const now = new Date('2026-12-18T12:00:00Z');
    const first = await ensureLocalTls(dir, 'Den Server', names, now);
    assert.equal(first.authorityReplaced, false);
    assert.equal((await ensureLocalTls(dir, 'Den Server', names, now)).authorityReplaced, false);

    // A read that fails for any reason but a missing file (here, a directory in the key's
    // place) is an error, not a first start: the authority files stay as they are.
    const key = join(dir, 'tls', 'authority-key.pem');
    const keyPem = await readFile(key, 'utf8');
    await rm(key);
    await mkdir(key);
    await assert.rejects(ensureLocalTls(dir, 'Den Server', names, now), { code: 'EISDIR' });
    await rm(key, { recursive: true });
    await writeFile(key, keyPem, { mode: 0o600 });
    const kept = await ensureLocalTls(dir, 'Den Server', names, now);
    assert.equal(kept.authorityFingerprint, first.authorityFingerprint);

    await writeFile(join(dir, 'tls', 'authority.pem'), 'not a certificate');
    const next = await ensureLocalTls(dir, 'Den Server', names, now);
    assert.equal(next.authorityReplaced, true);
    assert.notEqual(next.authorityFingerprint, first.authorityFingerprint);
    const files = await readdir(join(dir, 'tls'));
    assert.ok(files.some((file) => /^authority-key\.pem\..+\.bak$/.test(file)));
    assert.ok(files.some((file) => /^authority\.pem\..+\.bak$/.test(file)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an authority missing its key or its certificate is set aside, never overwritten', async () => {
  for (const lost of ['authority-key.pem', 'authority.pem']) {
    const dir = await mkdtemp(join(tmpdir(), 'ecs-tls-'));
    try {
      const now = new Date('2026-12-18T12:00:00Z');
      const first = await ensureLocalTls(dir, 'Den Server', names, now);
      const survivor = lost === 'authority.pem' ? 'authority-key.pem' : 'authority.pem';
      const kept = await readFile(join(dir, 'tls', survivor), 'utf8');
      await rm(join(dir, 'tls', lost));
      const next = await ensureLocalTls(dir, 'Den Server', names, now);
      assert.equal(next.authorityReplaced, true, lost);
      assert.equal(next.authorityReplacement, 'unusable', lost);
      assert.notEqual(next.authorityFingerprint, first.authorityFingerprint, lost);
      const files = await readdir(join(dir, 'tls'));
      const aside = files.find((file) => file.startsWith(`${survivor}.`) && file.endsWith('.bak'));
      assert.ok(aside, `${survivor} set aside when ${lost} is missing`);
      assert.equal(await readFile(join(dir, 'tls', aside), 'utf8'), kept);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('an expired authority is set aside and replaced; one not valid yet is kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-tls-'));
  try {
    const now = new Date('2026-12-18T12:00:00Z');
    const first = await ensureLocalTls(dir, 'Den Server', names, now);
    const authority = new X509Certificate(first.authorityDer);

    // A clock behind the authority's start is a clock that has not synced, not a reason to make
    // every device trust again.
    const early = await ensureLocalTls(
      dir,
      'Den Server',
      names,
      new Date(Date.parse(authority.validFrom) - 86_400_000),
    );
    assert.equal(early.authorityReplaced, false);
    assert.equal(early.authorityFingerprint, first.authorityFingerprint);

    const later = new Date(Date.parse(authority.validTo) + 86_400_000);
    const next = await ensureLocalTls(dir, 'Den Server', names, later);
    assert.equal(next.authorityReplaced, true);
    assert.equal(next.authorityReplacement, 'expired');
    assert.notEqual(next.authorityFingerprint, first.authorityFingerprint);
    const renewed = new X509Certificate(next.authorityDer);
    assert.ok(Date.parse(renewed.validTo) > later.getTime());
    const leaf = new X509Certificate(next.cert);
    assert.ok(leaf.verify(renewed.publicKey), 'the server certificate is reissued under it');
    const files = await readdir(join(dir, 'tls'));
    assert.ok(files.some((file) => /^authority-key\.pem\..+\.bak$/.test(file)));
    assert.ok(files.some((file) => /^authority\.pem\..+\.bak$/.test(file)));
    assert.equal(
      (await ensureLocalTls(dir, 'Den Server', names, later)).authorityReplaced,
      false,
      'the new authority is kept',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a server certificate that is not valid yet is reissued under the same authority', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-tls-'));
  try {
    const start = new Date('2026-12-18T12:00:00Z');
    const first = await ensureLocalTls(dir, 'Den Server', names, start);
    const authority = new X509Certificate(first.authorityDer);
    // Renew near expiry, so the stored leaf starts well after the authority does.
    const renewedAt = new Date(Date.parse(new X509Certificate(first.cert).validTo) - 86_400_000);
    const renewed = await ensureLocalTls(dir, 'Den Server', names, renewedAt);
    const renewedLeaf = new X509Certificate(renewed.cert);
    assert.ok(Date.parse(renewedLeaf.validFrom) > start.getTime());

    // The clock goes back past the leaf's start; the authority is still valid then.
    const rolledBack = new Date(start.getTime() + 30 * 86_400_000);
    assert.ok(rolledBack.getTime() < Date.parse(renewedLeaf.validFrom));
    assert.ok(rolledBack.getTime() >= Date.parse(authority.validFrom));
    const back = await ensureLocalTls(dir, 'Den Server', names, rolledBack);
    assert.equal(back.authorityReplaced, false);
    assert.equal(back.authorityFingerprint, first.authorityFingerprint);
    assert.notEqual(back.cert, renewed.cert, 'a leaf that is not valid yet is replaced');
    const leaf = new X509Certificate(back.cert);
    assert.ok(Date.parse(leaf.validFrom) <= rolledBack.getTime());
    assert.ok(Date.parse(leaf.validTo) > rolledBack.getTime());
    assert.ok(leaf.checkIssued(authority));
    assert.ok(leaf.verify(authority.publicKey), 'still chains to the same authority');
    assert.equal(
      (await ensureLocalTls(dir, 'Den Server', names, rolledBack)).cert,
      back.cert,
      'the reissued leaf is then kept',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a secure listener that cannot bind says why', () => {
  const failure = (code?: string) => Object.assign(new Error('listen failed'), { code });
  assert.equal(
    bindFailure(8443, failure('EADDRINUSE')),
    'Secure address unavailable: port 8443 is in use',
  );
  assert.equal(
    bindFailure(443, failure('EACCES')),
    'Secure address unavailable: could not listen on port 443 (EACCES)',
  );
  assert.equal(
    bindFailure(8443, failure()),
    'Secure address unavailable: could not listen on port 8443',
  );
});

test('the address to open prefers one the server holds over a .local name made from its hostname', () => {
  const covered = [
    '127.0.0.1',
    '::1',
    '192.168.1.50',
    'fd00::4',
    'fe80::1',
    'localhost',
    'studio.local',
  ];
  // A device that reached the server by a DNS alias may not resolve studio.local, so the LAN
  // address comes first and the .local name is offered beside it; link-local ones never are.
  assert.deepEqual(secureAddressNames(covered), {
    name: '192.168.1.50',
    alternatives: ['fd00::4', 'studio.local'],
  });
  assert.deepEqual(secureAddressNames(covered, '0.0.0.0').name, '192.168.1.50');
  // Bound to one covered address, that address is the one that answers.
  assert.equal(secureAddressNames(covered, 'fd00::4').name, 'fd00::4');
  assert.deepEqual(secureAddressNames(covered, '127.0.0.1'), {
    name: 'localhost',
    alternatives: [],
  });
  assert.deepEqual(secureAddressNames(['localhost', 'studio.local', '127.0.0.1']), {
    name: 'studio.local',
    alternatives: [],
  });
  assert.deepEqual(secureAddressNames(['localhost', '127.0.0.1']), {
    name: 'localhost',
    alternatives: [],
  });
});

test('calls to open the secure address at the same time share one listener', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-secure-'));
  const server = await openServer({ dataDir: dir, loginLimit: 50 });
  try {
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const opened = await Promise.all([
      server.holdSecureAddress({ host: '127.0.0.1', port: 0 }),
      server.holdSecureAddress({ host: '127.0.0.1', port: 0 }),
    ]);
    assert.deepEqual(opened, [true, true]);
    const secure = server.secureAddress();
    assert.ok(secure);
    assert.equal(await server.holdSecureAddress({ host: '127.0.0.1', port: 0 }), true);
    assert.equal(server.secureAddress()?.port, secure.port);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('shutting down while the secure address opens leaves no port listening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-secure-'));
  const server = await openServer({ dataDir: dir, loginLimit: 50 });
  try {
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const port = await freePort();
    const opening = server.holdSecureAddress({ host: '127.0.0.1', port });
    await server.close();
    await opening;
    assert.equal(await accepts(port), false);
    assert.equal(await server.holdSecureAddress({ host: '127.0.0.1', port }), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

test('remembered HTTPS sign-in survives a restart and remains revocable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-remember-'));
  let server = await openServer({ dataDir: dir, localTrust: false });
  try {
    const { issueToken } = await import('@ecs/auth');
    const bootstrap = issueToken();
    server.catalog.saveBootstrapHash(bootstrap.hash);
    const credentials = { username: 'owner', password: 'generated-long-password' };
    const setup = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/bootstrap',
      payload: { ...credentials, token: bootstrap.token },
    });
    assert.equal(setup.statusCode, 201);
    const path = '/api/v1/auth/login';
    const day = 86400000;
    const plain = await server.app.inject({
      method: 'POST',
      url: path,
      headers: { 'x-forwarded-proto': 'https' },
      payload: { ...credentials, rememberMe: true },
    });
    assert.equal(plain.statusCode, 200);
    assert.ok(Date.parse(plain.json().expiresAt) - Date.now() <= day / 2);
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    assert.ok(await server.holdSecureAddress({ host: '127.0.0.1', port: 0 }));
    const cert = await server.app.inject({ method: 'GET', url: '/setup/secure-access.cer' });
    const ca = new X509Certificate(cert.rawPayload).toString();
    const login = (rememberMe?: boolean) =>
      new Promise<{ token: string; expiresAt: string }>((resolve, reject) => {
        const request = httpsRequest(
          {
            host: '127.0.0.1',
            servername: 'localhost',
            port: server.secureAddress()!.port,
            ca,
            path,
            method: 'POST',
            headers: { 'content-type': 'application/json' },
          },
          (response) => {
            let body = '';
            response.on('data', (chunk) => {
              body += chunk;
            });
            response.on('end', () => {
              if (response.statusCode !== 200) return reject(new Error('HTTPS login failed'));
              resolve(JSON.parse(body));
            });
          },
        );
        request.on('error', reject);
        request.end(JSON.stringify({ ...credentials, rememberMe }));
      });
    assert.ok(Date.parse((await login()).expiresAt) - Date.now() <= day / 2);
    const session = await login(true);
    assert.ok(Date.parse(session.expiresAt) - Date.now() > 29 * day);
    assert.ok(Date.parse(session.expiresAt) - Date.now() <= 30 * day);
    await server.close();
    server = await openServer({ dataDir: dir, localTrust: false });
    const headers = { authorization: 'Bearer ' + session.token };
    const access = () => server.app.inject({ method: 'GET', url: '/api/v1/libraries', headers });
    assert.equal((await access()).statusCode, 200);
    assert.equal(
      (await server.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers })).statusCode,
      204,
    );
    assert.equal((await access()).statusCode, 401);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
