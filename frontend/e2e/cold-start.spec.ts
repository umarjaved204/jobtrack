// The free host's server asleep: it answers with its own page instead of the API until it has
// woken up (src/lib/api/wake.ts). The demo must explain the wait and start by itself, once.
import { expect, test } from './support/fixtures.ts';

const LOADING_PAGE = '<!doctype html><title>Starting</title><p>Service waking up</p>';

test('try the demo while the server is waking up', async ({ page }) => {
  let awake = false;
  const demoRequests: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    if (!awake) {
      await route.fulfill({ status: 503, contentType: 'text/html', body: LOADING_PAGE });
      return;
    }
    if (route.request().url().endsWith('/auth/demo')) demoRequests.push(route.request().method());
    await route.continue();
  });

  await page.goto('/');
  const notice = page.getByText('Waking the server up.');
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(notice).toBeHidden(); // nobody is waiting yet

  await page.getByRole('link', { name: 'Try the demo, no sign-up' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Setting up your demo' })).toBeVisible();
  await expect(notice).toBeVisible();

  awake = true;
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible({
    timeout: 45_000,
  });
  await expect(notice).toBeHidden();
  expect(demoRequests).toEqual(['POST']);
});
