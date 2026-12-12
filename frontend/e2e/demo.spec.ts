// "Try the demo" as a visitor meets it: one click, a filled account of their own that a
// reload keeps, and deleting it from Settings.
import { expect, test } from './support/fixtures.ts';

test('try the demo, look around, and delete it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Try the demo, no sign-up' }).click();

  const dashboard = page.getByRole('heading', { level: 1, name: 'Dashboard' });
  // Filling the account takes a second or two here, longer on a busy machine.
  await expect(dashboard).toBeVisible({ timeout: 30_000 });
  const banner = page.getByRole('region', { name: 'Demo account' });
  await expect(banner).toContainText('Your changes are deleted after 24 hours');

  // The refresh cookie restores it.
  await page.reload();
  await expect(dashboard).toBeVisible();
  await page.goto('/applications?view=table');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByText(/\b26\b/).first()).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Delete account…' }).click();
  const deleted = page.waitForResponse(
    (response) => response.request().method() === 'DELETE' && response.url().endsWith('/users/me'),
  );
  await page.getByRole('button', { name: 'Delete my account' }).click();
  expect((await deleted).status()).toBe(204);
  await expect(page).toHaveURL(/\/login\?reason=deleted$/);
});
