import { expect, signIn, test } from './fixture';

test('the sidebar leads to install steps and a plain account of what this browser can do', async ({
  page,
  fixture,
}, testInfo) => {
  await signIn(page, fixture);
  await page.getByRole('button', { name: 'Install app', exact: true }).click();
  await expect(page).toHaveURL(/settings=browser/);
  await expect(page.getByRole('heading', { name: 'This browser', exact: true })).toBeVisible();
  const install = page.getByRole('region', { name: 'Install as an app' });
  // Headless Chromium makes no install offer, so the page gives the menu steps.
  await expect(install.getByRole('listitem').first()).toHaveText('Open the browser menu.');
  await expect(page.getByRole('heading', { name: 'Turn on more', exact: true })).toBeVisible();
  await expect(page.getByText('Everything this browser offers', { exact: true })).toBeVisible();
  await expect(page.getByText('Game controllers', { exact: true })).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/ui/manifest.webmanifest',
  );
  const manifest = await page.request.get(`${fixture.origin}/ui/manifest.webmanifest`);
  expect((await manifest.json()).display).toBe('standalone');
  await page.screenshot({ path: testInfo.outputPath('this-browser-desktop.png'), fullPage: true });
});

test('the interface still opens and reports the outage when the server cannot be reached', async ({
  page,
  context,
  fixture,
}, testInfo) => {
  await signIn(page, fixture);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // The first load came from the server; the second is served through the stored copy.
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.goto(`${fixture.origin}/ui/`);
  await expect(
    page
      .getByRole('heading', { name: 'Can\u2019t reach your library' })
      .or(page.getByRole('heading', { name: "Can't reach your library" })),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try connecting again' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('this-browser-offline.png'), fullPage: true });
  // Back on the network, the same button brings the library back without a reload.
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Try connecting again' }).click();
  await expect(page.getByRole('button', { name: 'Arcade', exact: true })).toBeVisible();
});

test.describe('on an iPhone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });

  test('install steps are the Home Screen ones and the page fits the screen', async ({
    page,
    fixture,
  }, testInfo) => {
    await signIn(page, fixture);
    await page.goto(`${fixture.origin}/ui/?settings=browser`);
    const install = page.getByRole('region', { name: 'Install as an app' });
    await expect(install.getByRole('listitem').nth(1)).toHaveText('Choose Add to Home Screen.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: testInfo.outputPath('this-browser-phone.png'), fullPage: true });
  });
});

test('the isolated feature check runs without a game and remembers device preferences', async ({
  page,
  fixture,
}) => {
  await signIn(page, fixture);
  await page.goto(`${fixture.origin}/ui/?settings=browser`);
  const toggle = page.getByRole('switch', { name: /Allow large discs/ });
  await toggle.uncheck();
  await page.getByRole('link', { name: /Check features on the isolated/ }).click();
  await expect(page.getByRole('heading', { name: 'Player feature check' })).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText('WebAssembly threads').locator('..')).toContainText('Supported');
  await expect(page.getByText('SIMD', { exact: true }).locator('..')).toContainText('Supported');
});
