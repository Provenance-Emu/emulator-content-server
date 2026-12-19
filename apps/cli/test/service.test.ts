import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_HTTPS_PORT,
  FALLBACK_HTTPS_PORT,
  privateHttpsHost,
  selectHttpsPort,
} from '../src/https-port-options.js';
import { appendRotatingLog } from '../src/log.js';
import {
  type CommandResult,
  type CommandRunner,
  installService,
  LAUNCH_AGENT,
  registrationFile,
  renderRegistration,
  type ServiceSpec,
  SYSTEMD_UNIT,
  serveArguments,
  serviceStatus,
  TASK_NAME,
  uninstallService,
  writeServicePid,
} from '../src/service.js';

const SECRET = 'super-secret-token';
const PASSWORD = 'hunter2';

function spec(home: string, dataDir: string, platform: NodeJS.Platform): ServiceSpec {
  return {
    platform,
    home,
    dataDir,
    executable: '/usr/bin/node',
    script: '/opt/ecs/main.js',
    host: '127.0.0.1',
    port: 8473,
    advertise: false,
    allowLan: false,
    publicInternet: false,
    tlsTerminated: false,
    bootstrapped: true,
    uid: 501,
  };
}

function recordingRunner(): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: CommandRunner = (argv) => {
    calls.push([...argv]);
    return { status: 0, stdout: '', stderr: '' };
  };
  return { runner, calls };
}

test('each platform registration starts at login and carries no credential', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ecs-service-home-'));
  const dataDir = join(home, 'data');
  const previousToken = process.env.ECS_TOKEN;
  const previousPassword = process.env.PASSWORD;
  process.env.ECS_TOKEN = SECRET;
  process.env.PASSWORD = PASSWORD;
  try {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const text = renderRegistration(spec(home, dataDir, platform));
      assert.equal(text.includes(SECRET), false);
      assert.equal(text.includes(PASSWORD), false);
      assert.equal(text.includes('authorization'), false);
      assert.match(text, /--data/);
      assert.match(text, /--port/);
      if (platform === 'darwin') {
        assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
        assert.match(text, /<key>KeepAlive<\/key>\s*<true\/>/);
        assert.match(text, /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
        assert.doesNotMatch(text, /LaunchDaemons/);
      }
      if (platform === 'linux') {
        assert.match(text, /WantedBy=default\.target/);
        assert.doesNotMatch(text, /^User=root$/m);
      }
      if (platform === 'win32') {
        assert.match(text, /<LogonTrigger>/);
        assert.match(text, /<RunLevel>LeastPrivilege<\/RunLevel>/);
        assert.doesNotMatch(text, /HighestAvailable/);
      }
    }
    const raw = join(home, 'a&b');
    const escaped = renderRegistration({
      ...spec(home, raw, 'darwin'),
      dataDir: raw,
    });
    const written = resolve(raw)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
    assert.ok(escaped.includes(`<string>${written}</string>`));
    assert.equal(escaped.includes('a&b'), false);
  } finally {
    if (previousToken === undefined) delete process.env.ECS_TOKEN;
    else process.env.ECS_TOKEN = previousToken;
    if (previousPassword === undefined) delete process.env.PASSWORD;
    else process.env.PASSWORD = previousPassword;
    await rm(home, { recursive: true, force: true });
  }
});

test('installing twice leaves one registration and uninstall removes only that one', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ecs-service-home-'));
  const dataDir = join(home, 'data');
  const darwin = spec(home, dataDir, 'darwin');
  const { runner, calls } = recordingRunner();
  const agents = join(home, 'Library', 'LaunchAgents');
  try {
    await mkdir(agents, { recursive: true });
    await writeFile(join(agents, 'com.other.agent.plist'), 'leave me\n');
    await installService(darwin, runner);
    await installService(darwin, runner);
    const files = (await readdir(agents)).sort();
    assert.deepEqual(files, [LAUNCH_AGENT, 'com.other.agent.plist']);
    assert.equal(calls.filter((argv) => argv[1] === 'bootstrap').length, 2);
    const installed = await readFile(registrationFile(darwin) ?? '', 'utf8');
    assert.equal(installed.includes(SECRET), false);

    await uninstallService(darwin, runner);
    await uninstallService(darwin, runner);
    assert.deepEqual(await readdir(agents), ['com.other.agent.plist']);

    const linux = spec(home, dataDir, 'linux');
    await installService(linux, runner);
    await installService(linux, runner);
    const unitDir = join(home, '.config', 'systemd', 'user');
    assert.deepEqual(await readdir(unitDir), [SYSTEMD_UNIT]);
    await uninstallService(linux, runner);
    assert.deepEqual(await readdir(unitDir), []);

    const tasks = new Map<string, string>();
    const windows = spec(home, dataDir, 'win32');
    const taskRunner: CommandRunner = (argv) => {
      const name = argv[argv.indexOf('/TN') + 1] ?? '';
      if (argv.includes('/Create')) {
        const xmlPath = argv[argv.indexOf('/XML') + 1] ?? '';
        tasks.set(name, '');
        return { status: 0, stdout: xmlPath, stderr: '' } satisfies CommandResult;
      }
      if (argv.includes('/Delete')) {
        tasks.delete(name);
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'missing' };
    };
    await installService(windows, taskRunner);
    await installService(windows, taskRunner);
    assert.deepEqual([...tasks.keys()], [TASK_NAME]);
    await uninstallService(windows, taskRunner);
    assert.equal(tasks.size, 0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a public listen without TLS is refused before a registration is written', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ecs-service-home-'));
  const dataDir = join(home, 'data');
  try {
    await assert.rejects(
      () =>
        installService(
          {
            ...spec(home, dataDir, 'darwin'),
            host: '0.0.0.0',
            publicInternet: true,
            tlsTerminated: false,
          },
          () => {
            throw new Error('registration command ran');
          },
        ),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        (error as { code: string }).code === 'tls-required',
    );
    await assert.rejects(readdir(join(home, 'Library')));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('desktop setup only bootstraps a new login service and leaves an existing one intact', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ecs-service-home-'));
  try {
    const darwin = spec(home, join(home, 'data'), 'darwin');
    const file = registrationFile(darwin);
    assert.ok(file);
    await assert.rejects(() =>
      installService(darwin, () => ({ status: 1, stdout: '', stderr: 'failed' }), true),
    );
    await assert.rejects(() => readFile(file), { code: 'ENOENT' });

    const { runner, calls } = recordingRunner();
    await installService(darwin, runner, true);
    await assert.rejects(
      () => installService({ ...darwin, dataDir: join(home, 'other') }, runner, true),
      { code: 'EEXIST' },
    );
    assert.equal(await readFile(file, 'utf8'), renderRegistration(darwin));
    assert.deepEqual(calls, [['launchctl', 'bootstrap', 'gui/501', file]]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('status reports the registration, the process, and the port', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ecs-service-home-'));
  const dataDir = join(home, 'data');
  const darwin = spec(home, dataDir, 'darwin');
  try {
    const absent = await serviceStatus(darwin, () => ({ status: 1, stdout: '', stderr: '' }));
    assert.deepEqual(absent.lines, ['registration absent', 'process stopped']);
    await installService(darwin, () => ({ status: 0, stdout: '', stderr: '' }));
    await writeServicePid(dataDir, process.pid);
    const running = await serviceStatus(darwin, () => ({ status: 1, stdout: '', stderr: '' }));
    assert.equal(running.loaded, true);
    assert.equal(running.running, true);
    assert.equal(running.port, 8473);
    assert.deepEqual(running.lines, ['registration loaded', 'process running', 'port 8473']);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('log rotation keeps a bounded set, leaves the live file, and drops credentials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecs-service-log-'));
  try {
    const limits = { limit: 32, keep: 2 };
    await appendRotatingLog(dir, `${'x'.repeat(40)}\n`, limits);
    await appendRotatingLog(dir, `${'y'.repeat(40)}\n`, limits);
    await appendRotatingLog(dir, `${'z'.repeat(40)}\n`, limits);
    await appendRotatingLog(dir, `authorization: Bearer ${SECRET}\npassword=${PASSWORD}\n`, limits);
    const names = await readdir(dir);
    assert.equal(names.includes('ecs.log'), true);
    assert.equal(names.includes('ecs.log.3'), false);
    assert.ok(names.filter((name) => name.startsWith('ecs.log')).length <= 3);
    const live = await readFile(join(dir, 'ecs.log'), 'utf8');
    assert.match(live, /\[redacted\]/);
    for (const name of names) {
      const text = await readFile(join(dir, name), 'utf8');
      assert.equal(text.includes(SECRET), false, name);
      assert.equal(text.includes(PASSWORD), false, name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('WebDAV is opt-in and persists in each service registration', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const base = spec('/fixture', '/fixture/data', platform);
    assert.equal(renderRegistration(base).includes('--webdav'), false);
    assert.equal(renderRegistration({ ...base, webdavEnabled: false }).includes('--webdav'), false);
    assert.equal(renderRegistration({ ...base, webdavEnabled: true }).includes('--webdav'), true);
  }
});

test('optional CHD executable survives each service registration without credentials', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const base = spec('/fixture', '/fixture/data', platform);
    const configured = { ...base, chdmanPath: '/opt/decoder folder/chdman' };
    assert.doesNotMatch(renderRegistration(base), /--chdman/);
    const text = renderRegistration(configured);
    assert.match(text, /--chdman/);
    assert.match(text, /decoder folder/);
    assert.equal(text.includes(SECRET), false);
  }
});

test('service registration persists the selected player directory on every platform', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const text = renderRegistration(
      Object.assign(spec('/home/user', '/data', platform), { playerDir: '/opt/trusted-player' }),
    );
    assert.match(text, /--player-dir/);
    assert.match(text, /\/opt\/trusted-player/);
  }
});

test('CHD decoder and player directory coexist in every service argument array', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const configured = {
      ...spec('/fixture', '/fixture/data', platform),
      chdmanPath: '/opt/decoder folder/chdman',
      playerDir: '/opt/player folder',
      playerPluginsDir: '/opt/player plugins',
    };
    const args = serveArguments(configured);
    assert.equal(args[args.indexOf('--chdman') + 1], configured.chdmanPath);
    assert.equal(args[args.indexOf('--player-dir') + 1], configured.playerDir);
    assert.equal(args[args.indexOf('--player-plugins') + 1], configured.playerPluginsDir);
    const registration = renderRegistration(configured);
    assert.match(registration, /--chdman/);
    assert.match(registration, /--player-dir/);
  }
});

test('relative CHD decoder is rejected before any service registration is written', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ecs-invalid-decoder-'));
  try {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const selected = { ...spec(home, join(home, 'data'), platform), chdmanPath: 'relative-tool' };
      const recorded = recordingRunner();
      await assert.rejects(installService(selected, recorded.runner), /absolute executable path/);
      assert.deepEqual(await readdir(home), []);
      assert.deepEqual(recorded.calls, []);
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a service keeps its secure address choice', () => {
  const base = spec('/home/me', '/data', 'linux');
  assert.equal(
    serveArguments(base).includes('--https-port'),
    false,
    'default: decided at start-up',
  );
  assert.equal(serveArguments(base).includes('--no-https'), false);
  const chosen = serveArguments({ ...base, httpsPort: 9443 });
  assert.equal(chosen[chosen.indexOf('--https-port') + 1], '9443');
  assert.ok(serveArguments({ ...base, httpsPort: null }).includes('--no-https'));
});

test('the secure address never takes the plain port', () => {
  const lan = { host: '0.0.0.0', publicInternet: false, disabled: false, explicit: undefined };
  assert.equal(selectHttpsPort({ ...lan, port: 8473 }), DEFAULT_HTTPS_PORT);
  // The owner moved the plain port onto the default HTTPS port; the default steps aside.
  assert.equal(selectHttpsPort({ ...lan, port: DEFAULT_HTTPS_PORT }), FALLBACK_HTTPS_PORT);
  assert.notEqual(FALLBACK_HTTPS_PORT, DEFAULT_HTTPS_PORT);
  // A port the owner chose is theirs to fix.
  assert.throws(
    () => selectHttpsPort({ ...lan, port: 9000, explicit: '9000' }),
    /--https-port must differ from --port/,
  );
  assert.equal(selectHttpsPort({ ...lan, port: 8473, explicit: '9443' }), 9443);
  assert.throws(() => selectHttpsPort({ ...lan, port: 8473, explicit: 'x' }), /invalid/);
  assert.equal(selectHttpsPort({ ...lan, port: 8473, disabled: true }), null);
  assert.equal(selectHttpsPort({ ...lan, host: '127.0.0.1', port: 8473 }), null);
  assert.equal(selectHttpsPort({ ...lan, port: 8473, publicInternet: true }), null);
});

test('HTTPS alone can use a private interface without moving the plain service', async () => {
  const host = '127.0.0.1';
  const httpsHost = privateHttpsHost('192.168.1.20', host, false, false);
  const base = { ...spec('/home/me', '/data', 'linux'), host, httpsHost };
  const args = serveArguments(base);
  assert.equal(args[args.indexOf('--host') + 1], host);
  assert.equal(args[args.indexOf('--https-host') + 1], httpsHost);
  for (const address of ['', '0.0.0.0', '172.32.0.1', '192.168.0.999', 'localhost', '8.8.8.8'])
    assert.throws(() => privateHttpsHost(address, host, false, false), /private IPv4/);
  assert.throws(() => privateHttpsHost(httpsHost, host, true, false), /loopback/);
  assert.throws(() => privateHttpsHost(httpsHost, host, false, true), /loopback/);
  assert.throws(() => privateHttpsHost(httpsHost, '0.0.0.0', false, false), /loopback/);
  await assert.rejects(
    installService({ ...base, bootstrapped: false, allowLan: false }),
    /bootstrap/,
  );
});
