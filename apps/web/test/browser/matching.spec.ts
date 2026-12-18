import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, libraryTool, signIn, test } from './fixture';

test('library activity keeps its main actions and live progress visible on a phone', async ({
  page,
  fixture,
}) => {
  await fixture.legacy();
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await libraryTool(page, 'Library activity');
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.getByRole('dialog', { name: 'Library activity', exact: true });
  const actions = panel.locator('.matching-primary-actions');
  await expect(
    actions.getByRole('button', { name: 'Find missing artwork and details', exact: true }),
  ).toBeVisible();
  await expect(
    actions.getByRole('button', { name: 'Check folder files', exact: true }),
  ).toBeVisible();
  await expect(actions.locator('button')).toHaveCount(2);
  for (const button of await actions.getByRole('button').all()) {
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const secondary = panel.locator('.matching-secondary-actions');
  const width = (await secondary.boundingBox())?.width ?? 0;
  expect(width).toBeLessThan((await panel.locator('.matching-page').boundingBox())?.width ?? 0);
  await actions
    .getByRole('button', { name: 'Find missing artwork and details', exact: true })
    .click();
  await expect(panel.getByRole('region', { name: 'Library job progress' })).toBeVisible();
  const progressBounds = await panel.getByRole('progressbar').boundingBox();
  expect((progressBounds?.y ?? 0) + (progressBounds?.height ?? 0)).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('an owner can save title and system lookup hints for an indexed game', async ({
  page,
  fixture,
}) => {
  await fixture.legacy();
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await panel.getByText('Improve lookup', { exact: true }).click();
  await panel.getByRole('textbox', { name: 'Game title for lookup' }).fill('Generated title');
  await panel.getByRole('textbox', { name: 'System identifier' }).fill('com.provenance.nes');
  await panel.getByRole('button', { name: 'Save lookup hints' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Lookup hints saved.' })).toBeVisible();
  const source = (await fixture.client.sources()).items.find(
    (item) => item.name === 'external.nes',
  );
  expect(source).toBeTruthy();
  expect((await fixture.client.sourceSelections(source?.id ?? '')).lookupHints).toEqual({
    title: 'Generated title',
    systemId: 'com.provenance.nes',
  });
});

for (const bulk of [false, true])
  test(`${bulk ? 'library' : 'game'} matching cannot start with only disabled online providers selected`, async ({
    page,
    fixture,
  }) => {
    await fixture.legacy();
    await signIn(page, fixture);
    await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
    if (bulk) await libraryTool(page, 'Library activity');
    else await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
    const panel = bulk
      ? page.getByRole('dialog', { name: 'Library activity', exact: true })
      : page.getByRole('region', { name: 'Metadata and artwork matching' });
    const action = panel.getByRole('button', {
      name: bulk ? 'Find missing artwork and details' : 'Find matches',
      exact: true,
    });
    await expect(action).toBeEnabled();
    await panel
      .locator('summary')
      .filter({ hasText: /^Matching options$/ })
      .click();
    const online = panel.getByRole('checkbox', { name: 'Include online providers', exact: true });
    await expect(online).toBeChecked();
    await online.uncheck();
    await panel
      .locator('summary')
      .filter({ hasText: /^Choose where to look$/ })
      .click();
    const local = panel.getByRole('checkbox', { name: /on this server$/ });
    expect(await local.count()).toBeGreaterThan(0);
    for (const checkbox of await local.all()) await checkbox.uncheck();
    await expect(action).toBeDisabled();
    await panel.getByRole('checkbox', { name: 'Include online providers', exact: true }).check();
    await expect(action).toBeEnabled();
  });

test('committed match saves and removals survive a lost response without duplicate writes', async ({
  page,
  fixture,
}) => {
  const root = await fixture.legacy();
  await writeFile(
    join(root.path, 'external.json'),
    JSON.stringify({ title: 'Generated match title' }),
  );
  await fixture.client.scanRoot(root.id);
  let writes = 0;
  await page.route(
    (url) => /^\/api\/v1\/sources\/[^/]+\/matches\/selections(?:\/[^/]+)?$/.test(url.pathname),
    async (route) => {
      if (!['PUT', 'DELETE'].includes(route.request().method())) return route.continue();
      const response = await route.fetch();
      if (!response.ok()) {
        await route.fulfill({ response });
        expect(response.status()).toBe(200);
        return;
      }
      writes++;
      await route.abort('failed');
    },
  );
  // Keep a manual review candidate for testing recovery of a committed explicit choice.
  await page.route('**/api/v1/sources/*/matches', (route) =>
    route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), autoSave: false }),
    }),
  );
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await matching
    .locator('summary')
    .filter({ hasText: /^Matching options$/ })
    .click();
  await matching.getByRole('checkbox', { name: 'Include online providers', exact: true }).uncheck();
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await matching.getByRole('button', { name: 'Save metadata', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved metadata', exact: true }),
  ).toBeVisible();
  await expect(matching.getByRole('alert')).toHaveCount(0);
  expect(writes).toBe(1);
  await matching.getByRole('button', { name: 'Remove saved metadata', exact: true }).click();
  await expect(matching.getByText('No matches have been saved for this game.')).toBeVisible();
  await expect(matching.getByRole('alert')).toHaveCount(0);
  expect(writes).toBe(2);
});

for (const bulk of [false, true])
  test(`a temporary provider-list failure retries in the ${bulk ? 'library' : 'game'} matching panel`, async ({
    page,
    fixture,
  }) => {
    await fixture.legacy();
    let reads = 0;
    await page.route('**/api/v1/matching/plugins', async (route) => {
      if (++reads === 1)
        await route.fulfill({
          status: 503,
          json: {
            type: 'urn:ecs:problem:unavailable',
            title: 'Provider list temporarily unavailable',
            status: 503,
          },
        });
      else await route.continue();
    });
    await signIn(page, fixture);
    await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
    if (bulk) await libraryTool(page, 'Library activity');
    else await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
    const panel = bulk
      ? page.getByRole('dialog', { name: 'Library activity', exact: true })
      : page.getByRole('region', { name: 'Metadata and artwork matching' });
    const action = panel.getByRole('button', {
      name: bulk ? 'Find missing artwork and details' : 'Find matches',
      exact: true,
    });
    await expect(panel.getByRole('alert')).toContainText('Provider list temporarily unavailable');
    await expect(action).toBeDisabled();
    await panel.getByRole('button', { name: 'Retry matching providers', exact: true }).click();
    await expect(action).toBeEnabled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    expect(reads).toBe(2);
  });

test('lookups open a populated category and retain the selected category while it has suggestions', async ({
  page,
  fixture,
}) => {
  await fixture.legacy();
  let lookups = 0;
  await page.route('**/api/v1/sources/*/matches/*/artwork/*', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
        'base64',
      ),
    }),
  );
  await page.route('**/api/v1/sources/*/matches', async (route) => {
    lookups++;
    const kinds =
      lookups === 1 ? ['artwork'] : lookups === 2 ? ['metadata', 'artwork'] : ['metadata'];
    await route.fulfill({
      json: {
        sourceId: new URL(route.request().url()).pathname.split('/')[4],
        requestId: `lookup-${lookups}`,
        plugins: [],
        problems: [],
        candidates: kinds.map((kind) => ({
          id: `${lookups}-${kind}`,
          providerId: 'org.ecs.local',
          kind,
          title: `Suggestion ${lookups}`,
          confidence: 'local',
          metadata:
            kind === 'metadata'
              ? {
                  publisher: 'Generated Publisher',
                  developer: 'Generated Developer',
                  year: '1996',
                  description: 'Generated summary',
                  catalogShard: 'NES-0001',
                  crc32: '1234abcd',
                  serials: '["TEST-123"]',
                  matchEvidence: 'saved-selection',
                }
              : {},
        })),
      },
    });
  });
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await expect(matching.getByRole('button', { name: 'Artwork (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(matching.getByRole('heading', { name: 'Suggestion 1' })).toBeVisible();
  const artwork = matching.getByRole('img', { name: 'Artwork suggestion for Suggestion 1' });
  await expect(artwork).toBeVisible();
  await expect.poll(() => artwork.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await expect(matching.getByRole('heading', { name: 'Suggestion 2' })).toBeVisible();
  await expect(matching.getByRole('button', { name: 'Artwork (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await expect(matching.getByRole('button', { name: 'Metadata (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(matching.getByRole('heading', { name: 'Suggestion 3' })).toBeVisible();
  await expect(matching.getByText('Generated Publisher')).toBeVisible();
  await expect(matching.getByText('Generated Developer')).toBeVisible();
  await expect(matching.getByText('Generated summary')).toBeVisible();
  await expect(matching.getByText('NES-0001')).toBeHidden();
  const evidence = matching.locator('.matching-evidence');
  await expect(evidence.getByText('NES-0001')).toBeHidden();
  await evidence.locator('summary').click();
  await expect(evidence.getByText('Catalog shard')).toBeVisible();
  await expect(evidence.getByText('Matches saved game details')).toBeVisible();
});

test('a transient saved-match load can retry inside the open game', async ({ page, fixture }) => {
  await fixture.legacy();
  let reads = 0;
  await page.route(
    (url) => /^\/api\/v1\/sources\/[^/]+\/matches\/selections$/.test(url.pathname),
    async (route) => {
      if (++reads === 1)
        await route.fulfill({
          status: 503,
          json: {
            type: 'urn:ecs:problem:unavailable',
            title: 'Temporarily unavailable',
            status: 503,
          },
        });
      else await route.continue();
    },
  );
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  // The game page reports the failed read once, above its panels.
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(matching.getByText('No matches have been saved for this game.')).toHaveCount(0);
  await matching.getByRole('button', { name: 'Retry saved matches', exact: true }).click();
  await expect(matching.getByText('No matches have been saved for this game.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(matching.getByRole('button', { name: 'Retry saved matches' })).toHaveCount(0);
  expect(reads).toBe(2);
});

test('organization is opt-in, previews before copy or move, and retains moved records', async ({
  page,
  fixture,
}) => {
  const { mkdir, readFile } = await import('node:fs/promises');
  const root = await fixture.legacy();
  await writeFile(
    join(root.path, 'external.json'),
    JSON.stringify({ title: 'Organized generated game' }),
  );
  const targetPath = join(fixture.directory, 'Organized files');
  await mkdir(targetPath);
  const target = await fixture.client.addRoot({
    path: targetPath,
    label: 'Organization destination',
  });
  await fixture.client.scanRoot(root.id);
  const sources = await fixture.client.sources();
  const original = sources.items.find((source) => source.name === 'external.nes');
  expect(original).toBeTruthy();
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  // A local companion match is saved by the search itself.
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved metadata', exact: true }),
  ).toBeVisible();
  const organization = page.getByRole('region', { name: 'Organize original file', exact: true });
  await expect(organization.getByRole('button', { name: 'Confirm copy' })).toHaveCount(0);
  await organization.getByRole('button', { name: 'Organize files', exact: true }).click();
  await organization.getByRole('combobox', { name: /^Destination folder/ }).selectOption(target.id);
  await organization.getByRole('button', { name: 'Preview organization', exact: true }).click();
  await expect(
    organization.getByRole('button', { name: 'Confirm copy', exact: true }),
  ).toBeVisible();
  await expect(
    organization.getByText(/Organized generated game\/external.nes/, { exact: false }),
  ).toBeVisible();
  expect(await readFile(join(root.path, 'external.nes'))).toEqual(
    Buffer.from([78, 69, 83, 26, 0, 0, 0, 0]),
  );
  await organization.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(
    (await fixture.client.sources()).items.filter((source) => source.rootId === target.id),
  ).toHaveLength(0);
  await organization.getByRole('button', { name: 'Organize files', exact: true }).click();
  await organization.getByRole('combobox', { name: /^Destination folder/ }).selectOption(target.id);
  await organization.getByRole('combobox', { name: /^Action/ }).selectOption('move');
  await organization.getByRole('button', { name: 'Preview organization', exact: true }).click();
  await organization.getByRole('button', { name: 'Confirm move', exact: true }).click();
  await expect(organization.getByRole('status')).toContainText('File moved');
  await fixture.client.scanRoot(target.id);
  const moved = (await fixture.client.sources()).items.find((source) => source.id === original?.id);
  expect(moved?.title).toBe('Organized generated game');
  expect((await fixture.client.sourceSelections(original?.id ?? '')).matches).toHaveLength(1);
  await organization.getByRole('button', { name: 'Organize files', exact: true }).click();
  await organization.getByRole('combobox', { name: /^Destination folder/ }).selectOption(root.id);
  await organization.getByRole('combobox', { name: /^Action/ }).selectOption('copy');
  await organization.getByRole('button', { name: 'Preview organization', exact: true }).click();
  await organization.getByRole('button', { name: 'Confirm copy', exact: true }).click();
  await expect(organization.getByRole('status')).toContainText('File copied');
  const copies = (await fixture.client.sources()).items.filter((source) => source.kind === 'rom');
  expect(copies).toHaveLength(2);
  const copy = copies.find((source) => source.id !== original?.id);
  expect(copy?.rootId).toBe(root.id);
  expect(copy?.title).toBe('Organized generated game');
  expect((await fixture.client.sourceSelections(copy?.id ?? '')).matches).toHaveLength(1);

  await expect(
    page.getByRole('heading', { name: 'Organized generated game', exact: true, level: 1 }),
  ).toBeVisible();
});

test('automatic Copy needs preview opt-in, runs on saves, and can be disabled from folder settings', async ({
  page,
  fixture,
}) => {
  const { mkdir } = await import('node:fs/promises');
  const root = await fixture.legacy();
  await writeFile(
    join(root.path, 'external.json'),
    JSON.stringify({ title: 'Automatic generated game' }),
  );
  await writeFile(
    join(root.path, 'external.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const targetPath = join(fixture.directory, 'Auto target');
  await mkdir(targetPath);
  const target = await fixture.client.addRoot({ path: targetPath, label: 'Automatic destination' });
  await fixture.client.scanRoot(root.id);
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await page.route('**/api/v1/sources/*/matches', (route) =>
    route.continue({
      postData: JSON.stringify({
        ...route.request().postDataJSON(),
        autoSave: false,
        online: false,
        providerIds: ['org.ecs.local'],
      }),
    }),
  );
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await matching.getByRole('button', { name: 'Save metadata', exact: true }).click();
  const organization = page.getByRole('region', { name: 'Organize original file', exact: true });
  expect(
    (await fixture.client.sources()).items.filter((source) => source.rootId === target.id),
  ).toHaveLength(0);
  await organization.getByRole('button', { name: 'Organize files', exact: true }).click();
  await organization.getByRole('combobox', { name: /^Destination folder/ }).selectOption(target.id);
  await organization.getByRole('button', { name: 'Preview organization', exact: true }).click();
  await organization
    .getByRole('button', { name: 'Confirm automatic Copy for this source folder', exact: true })
    .click();
  await expect(
    organization.getByRole('status').filter({ hasText: 'Automatic Copy is enabled' }),
  ).toBeVisible();
  expect(
    (await fixture.client.sources()).items.filter((source) => source.rootId === target.id),
  ).toHaveLength(0);
  await matching.getByRole('button', { name: 'Artwork (1)', exact: true }).click();
  await matching.getByRole('button', { name: 'Save front cover', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved front cover', exact: true }),
  ).toBeVisible();
  const copies = (await fixture.client.sources()).items.filter(
    (source) => source.rootId === target.id && source.kind === 'rom',
  );
  expect(copies).toHaveLength(1);
  expect(
    (await fixture.client.sourceSelections(copies[0]?.id ?? '')).matches
      .map((match) => match.kind)
      .sort(),
  ).toEqual(['artwork', 'metadata']);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Open Scans & details', exact: true }).click();
  await page.getByRole('button', { name: 'More actions for External folder', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Folder settings/ }).click();
  const policy = page
    .getByRole('dialog', { name: /^Folder settings/ })
    .getByRole('region', { name: 'Automatic organization', exact: true });
  await expect(policy.getByRole('status')).toHaveText(
    'Automatic copy to Automatic destination is on.',
  );
  await policy
    .getByRole('button', { name: 'Turn off automatic organization', exact: true })
    .click();
  // A transient "Updating…" status can sit beside the result, so match the result itself.
  await expect(
    policy.getByRole('status').filter({ hasText: 'Automatic organization is off' }),
  ).toBeVisible();
  expect((await fixture.client.sourceOrganizationPolicy(root.id)).enabled).toBe(false);
});

test('automatic Move waits for local artwork review and preserves the game and both choices', async ({
  page,
  fixture,
}) => {
  const { mkdir } = await import('node:fs/promises');
  const root = await fixture.legacy();
  await writeFile(
    join(root.path, 'external.json'),
    JSON.stringify({ title: 'Automatic moved game' }),
  );
  await writeFile(
    join(root.path, 'external.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const targetPath = join(fixture.directory, 'Auto move target');
  await mkdir(targetPath);
  const target = await fixture.client.addRoot({ path: targetPath, label: 'Move destination' });
  await fixture.client.scanRoot(root.id);
  const original = (await fixture.client.sources()).items.find((source) => source.kind === 'rom');
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const organization = page.getByRole('region', { name: 'Organize original file', exact: true });
  await organization.getByRole('button', { name: 'Organize files', exact: true }).click();
  await organization.getByRole('combobox', { name: /^Destination folder/ }).selectOption(target.id);
  await organization.getByRole('combobox', { name: /^Action/ }).selectOption('move');
  await organization.getByRole('button', { name: 'Preview organization', exact: true }).click();
  await organization
    .getByRole('button', { name: 'Confirm automatic Move for this source folder', exact: true })
    .click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await page.route('**/api/v1/sources/*/matches', (route) =>
    route.continue({
      postData: JSON.stringify({
        ...route.request().postDataJSON(),
        autoSave: false,
        online: false,
        providerIds: ['org.ecs.local'],
      }),
    }),
  );
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await matching.getByRole('button', { name: 'Save metadata', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved metadata', exact: true }),
  ).toBeVisible();
  expect(
    (await fixture.client.sources()).items.find((source) => source.id === original?.id)?.rootId,
  ).toBe(root.id);
  await matching.getByRole('button', { name: 'Artwork (1)', exact: true }).click();
  await matching.getByRole('button', { name: 'Save front cover', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved front cover', exact: true }),
  ).toBeVisible();
  expect(
    (await fixture.client.sources()).items.find((source) => source.id === original?.id)?.rootId,
  ).toBe(target.id);
  expect(
    (await fixture.client.sourceSelections(original?.id ?? '')).matches
      .map((match) => match.kind)
      .sort(),
  ).toEqual(['artwork', 'metadata']);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Open Scans & details', exact: true }).click();
  await page.getByRole('button', { name: 'More actions for External folder', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Folder settings/ }).click();
  const policy = page
    .getByRole('dialog', { name: /^Folder settings/ })
    .getByRole('region', { name: 'Automatic organization', exact: true });
  await policy
    .getByRole('button', { name: 'Turn off automatic organization', exact: true })
    .click();
  // A transient "Updating…" status can sit beside the result, so match the result itself.
  await expect(
    policy.getByRole('status').filter({ hasText: 'Automatic organization is off' }),
  ).toBeVisible();
});

test('front, back, disc and manual choices coexist with role filtering and a PDF download', async ({
  page,
  fixture,
}) => {
  const root = await fixture.legacy();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
  for (const role of ['front', 'back', 'disc'])
    await writeFile(join(root.path, `external ${role}.png`), png);
  const pdf = Buffer.from('%PDF-1.4\nGenerated manual\n%%EOF');
  await writeFile(join(root.path, 'external manual.pdf'), pdf);
  await fixture.client.scanRoot(root.id);
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  const filter = matching.getByRole('combobox', { name: 'Artwork type', exact: true });
  for (const [role, label] of [
    ['front', 'front cover'],
    ['back', 'back cover'],
    ['disc', 'disc label'],
    ['manual', 'manual'],
  ]) {
    // The search saves local cover art itself; a manual is still an explicit choice.
    await filter.selectOption(role);
    if (role === 'manual')
      await matching.getByRole('button', { name: `Save ${label}`, exact: true }).click();
    await expect(
      matching.getByRole('button', { name: `Remove saved ${label}`, exact: true }),
    ).toBeVisible();
  }
  // The game page loads every saved picture itself; nothing needs a Preview click.
  await expect(matching.locator('img[alt^="Saved artwork"]')).toHaveCount(3);
  const pending = page.waitForEvent('download');
  await matching.getByRole('button', { name: 'Download manual', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('external manual.pdf');
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(await download.path())).toEqual(pdf);
  await matching.getByRole('button', { name: 'Remove saved back cover', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved front cover', exact: true }),
  ).toBeVisible();
  await expect(
    matching.getByRole('button', { name: 'Remove saved manual', exact: true }),
  ).toBeVisible();
  await expect(
    matching.getByRole('button', { name: 'Remove saved back cover', exact: true }),
  ).toHaveCount(0);
});

test('a search defaults to all online sources and saves local metadata and artwork without a save click', async ({
  page,
  fixture,
}) => {
  const root = await fixture.legacy();
  await writeFile(
    join(root.path, 'external.json'),
    JSON.stringify({ title: 'Automatically matched game' }),
  );
  await writeFile(
    join(root.path, 'external.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
  await fixture.client.scanRoot(root.id);
  const providers = (await fixture.client.matchingPlugins()).plugins
    .filter((plugin) => plugin.kind === 'provider')
    .map((plugin) => plugin.id)
    .sort();
  await page.route('**/api/v1/sources/*/matches', async (route) => {
    const options = route.request().postDataJSON();
    expect(options.online).toBe(true);
    expect(options.checksum).toBe(true);
    expect(options.autoSave).toBe(true);
    expect([...options.providerIds].sort()).toEqual(providers);
    // Exercise automatic saving with generated local fixtures and no external network lookup.
    await route.continue({ postData: JSON.stringify({ ...options, online: false }) });
  });
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Unassigned folders', exact: true }).click();
  await page.getByRole('button', { name: 'Open external.nes', exact: true }).click();
  const matching = page.getByRole('region', { name: 'Metadata and artwork matching' });
  await matching.getByRole('button', { name: 'Find matches', exact: true }).click();
  await expect(
    matching.getByRole('button', { name: 'Remove saved metadata', exact: true }),
  ).toBeVisible();
  await expect(
    matching.getByRole('button', { name: 'Remove saved front cover', exact: true }),
  ).toBeVisible();
  await expect(matching.getByText('Saved 2 matches automatically.', { exact: true })).toBeVisible();
  const art = matching.getByRole('img', { name: 'Saved artwork for external' });
  await expect.poll(() => art.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
});
