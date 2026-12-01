// Email verification and password reset, end to end with real mail: the API sends over
// SMTP to Mailpit and the test opens the links from the emails, as a user would (ADR 0002).
// One combined flow: verify, then reset; the old password fails; each link works once;
// other sessions end; an unknown address gets the same answer and no email.
import type { Browser, Page } from '@playwright/test';

import { newUser, signUpViaApi } from './support/api.ts';
import { BASE_URL } from './support/env.ts';
import { expect, test } from './support/fixtures.ts';
import { clearInbox, countEmails, linkFromEmail } from './support/mailpit.ts';

const VERIFY_SUBJECT = 'Confirm your email address for JobTrack';
const RESET_SUBJECT = 'Reset your JobTrack password';
const NEW_PASSWORD = 'tidewater-lantern-2026';

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** A separate browser (its own cookie jar) signed in through the login form. */
async function signInElsewhere(browser: Browser, email: string, password: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(heading(page, 'Dashboard')).toBeVisible();
  return page;
}

test('verify the address, reset the password, and sign every session out', async ({
  page,
  context,
  browser,
  request,
}) => {
  await clearInbox(request);
  const user = await signUpViaApi(context, newUser('Tendai Moyo'));

  // ---- Verify: the banner asks, the emailed link confirms, once.
  await page.goto('/dashboard');
  const banner = page.getByRole('region', { name: 'Confirm your email address' });
  await expect(banner).toContainText(user.email);

  const verifyLink = await linkFromEmail(request, {
    to: user.email,
    subject: VERIFY_SUBJECT,
    path: '/verify-email',
  });
  const linkTab = await context.newPage();
  await linkTab.goto(verifyLink);
  await expect(heading(linkTab, 'Email confirmed')).toBeVisible();
  await expect(linkTab).toHaveURL(`${BASE_URL}/verify-email`); // token gone from the address

  await page.reload();
  await expect(heading(page, 'Dashboard')).toBeVisible();
  await expect(banner).toBeHidden();

  await linkTab.close();
  // A fresh tab, as from the email client: the same tab is already on /verify-email, and a
  // URL that differs only by its #fragment doesn't reload the page.
  const secondTab = await context.newPage();
  await secondTab.goto(verifyLink);
  await expect(heading(secondTab, 'This link doesn’t work')).toBeVisible();
  await secondTab.close();

  // A second device, signed in before the reset.
  const otherDevice = await signInElsewhere(browser, user.email, user.password);

  // ---- Ask for a reset, signed out: an unknown address gets the same answer, no email.
  const resetContext = await browser.newContext();
  const resetPage = await resetContext.newPage();
  const askFor = async (email: string) => {
    await resetPage.goto('/login');
    await resetPage.getByRole('link', { name: 'Forgot your password?' }).click();
    await expect(heading(resetPage, 'Reset your password')).toBeVisible();
    await resetPage.getByLabel('Email').fill(email);
    const answered = resetPage.waitForResponse('**/api/v1/auth/password-reset');
    await resetPage.getByRole('button', { name: 'Send the link' }).click();
    const response = await answered;
    await expect(heading(resetPage, 'Check your inbox')).toBeVisible();
    return { status: response.status(), body: await response.text() };
  };
  const unknownEmail = newUser().email;
  const unknown = await askFor(unknownEmail);
  const known = await askFor(user.email);
  expect(unknown).toEqual(known);

  const resetLink = await linkFromEmail(request, {
    to: user.email,
    subject: RESET_SUBJECT,
    path: '/reset-password',
  });
  // Asked first, so anything sent to it would already be there.
  expect(await countEmails(request, unknownEmail, RESET_SUBJECT)).toBe(0);

  // ---- Reset: opening the link spends nothing; the new password is what sends the token.
  await resetPage.goto(resetLink);
  await expect(heading(resetPage, 'Choose a new password')).toBeVisible();
  await expect(resetPage).toHaveURL(`${BASE_URL}/reset-password`);
  await resetPage.getByLabel('New password').fill(NEW_PASSWORD);
  await resetPage.getByRole('button', { name: 'Save new password' }).click();
  await expect(heading(resetPage, 'Sign in')).toBeVisible();
  await expect(resetPage.getByRole('status')).toContainText('Your password has been changed');

  // The old password fails; the new one works.
  await resetPage.getByLabel('Email').fill(user.email);
  await resetPage.getByLabel('Password', { exact: true }).fill(user.password);
  await resetPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(resetPage.getByRole('alert')).toContainText('Incorrect email or password');
  await resetPage.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD);
  await resetPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(heading(resetPage, 'Dashboard')).toBeVisible();

  // The reset link works once.
  const reuseContext = await browser.newContext();
  const reusePage = await reuseContext.newPage();
  await reusePage.goto(resetLink);
  await reusePage.getByLabel('New password').fill('another-new-password');
  await reusePage.getByRole('button', { name: 'Save new password' }).click();
  await expect(heading(reusePage, 'This link doesn’t work')).toBeVisible();

  // ---- Every session from before the reset has ended.
  for (const stale of [page, otherDevice]) {
    await stale.reload();
    await expect(heading(stale, 'Sign in')).toBeVisible();
  }

  await Promise.all(
    [otherDevice.context(), resetContext, reuseContext].map((browserContext) =>
      browserContext.close(),
    ),
  );
});
