import { expect, test } from './fixture';

// The disposable loopback server generates its own authority for this test.
test.use({ ignoreHTTPSErrors: true, serviceWorkers: 'block' });

test('a trusted HTTPS browser reconnects after an interrupted reload', async ({
  page,
  fixture,
}) => {
  let logins = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/auth/login') logins++;
  });
  await fixture.holdSecureAddress({ host: '127.0.0.1', port: 0 });
  await page.goto(`https://127.0.0.1:${fixture.secureAddress()!.port}/ui/`);
  const remember = page.getByRole('checkbox', { name: /Stay signed in/ });
  await expect(remember).not.toBeChecked();
  await remember.check();
  await page.getByLabel('Username', { exact: true }).fill('browser-owner');
  await page.getByLabel('Password', { exact: true }).fill(fixture.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('.library-sidebar')).toBeVisible();
  await page.route('**/api/v1/browse-libraries', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.reload();
  await expect(page.getByText(/Reconnecting to your library/)).toBeVisible();
  await expect(remember).toHaveCount(0);
  await page.unroute('**/api/v1/browse-libraries');
  await page.getByRole('button', { name: 'Retry now' }).click();
  await expect(page.locator('.library-sidebar')).toBeVisible();
  expect(logins).toBe(1);
});
