// The prerendered landing page as a browser gets it: readable before any JavaScript, taken
// over by React without a repair, and never served on another route.
import { expect, test } from './support/fixtures.ts';

const HEADLINE = 'Every application, on the record.';

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the pitch is readable and nothing can be submitted', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('JobTrack: every application, on the record');
    await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Start tracking, free' })).toBeVisible();
    await expect(page.locator('form')).toHaveCount(0);
  });

  test('a client route is the empty shell', async ({ page }) => {
    await page.goto('/applications');
    await expect(page.locator('#root')).toBeEmpty();
  });
});

test('hydrates with a saved dark theme and opens sign-up', async ({ page, issues }) => {
  await page.addInitScript(() => localStorage.setItem('jobtrack:theme', 'dark'));
  await page.goto('/');
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/dark/);

  await page.getByRole('link', { name: 'Start tracking, free' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Create your account' })).toBeVisible();
  await expect(page).toHaveTitle(/Create/);
  // React reports a hydration mismatch as an uncaught error (minified, with a link).
  expect(issues.pageErrors).toEqual([]);
});
