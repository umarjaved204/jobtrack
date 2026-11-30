import { focusManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { mockAuthBackend, RESEND_LIMIT, testUser } from '@/test/msw';
import { findPageHeading, renderApp } from '@/test/render-app';

const unverified = { ...testUser, email_verified_at: null };
// A page inside the app shell that loads no data of its own.
const SHELL_PAGE = '/no-such-page';
const SHELL_HEADING = 'Stop the presses';

const banner = () => screen.queryByRole('region', { name: 'Confirm your email address' });
const bannerStatus = () =>
  within(screen.getByRole('region', { name: 'Confirm your email address' })).getByRole('status');

afterEach(() => {
  focusManager.setFocused(undefined);
});

describe('confirm-your-email banner', () => {
  it('asks an unconfirmed user to open the link, naming the address', async () => {
    mockAuthBackend({ signedIn: true, user: unverified });
    renderApp(SHELL_PAGE);

    await findPageHeading(SHELL_HEADING);
    expect(
      await screen.findByRole('region', { name: 'Confirm your email address' }),
    ).toHaveTextContent(`Open the link we sent to ${testUser.email}.`);
  });

  it('is absent for a confirmed user, who never asks the server about email', async () => {
    const backend = mockAuthBackend({ signedIn: true });
    renderApp(SHELL_PAGE);

    await findPageHeading(SHELL_HEADING);
    expect(banner()).not.toBeInTheDocument();
    expect(backend.calls).not.toContain('config');
  });

  it('is absent when the server sends no email', async () => {
    const backend = mockAuthBackend({ signedIn: true, user: unverified, emailDelivery: false });
    renderApp(SHELL_PAGE);

    await findPageHeading(SHELL_HEADING);
    await waitFor(() => expect(backend.calls).toContain('config'));
    expect(banner()).not.toBeInTheDocument();
  });

  it('sends a new link, then says when to try again once over the limit', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ signedIn: true, user: unverified });
    renderApp(SHELL_PAGE);

    const resend = await screen.findByRole('button', { name: 'Send a new link' });
    await user.click(resend);
    await waitFor(() =>
      expect(bannerStatus()).toHaveTextContent(
        `We’ve sent a new link to ${testUser.email}. Earlier links no longer work.`,
      ),
    );

    for (let n = 1; n < RESEND_LIMIT; n++) await user.click(resend);
    await waitFor(() => expect(backend.resends).toBe(RESEND_LIMIT));
    await user.click(resend);

    await waitFor(() =>
      expect(bannerStatus()).toHaveTextContent(
        'You’ve asked for several links already. Try again in 25 minutes.',
      ),
    );
  });

  it('goes away on “Not now”', async () => {
    const user = userEvent.setup();
    mockAuthBackend({ signedIn: true, user: unverified });
    renderApp(SHELL_PAGE);

    await user.click(await screen.findByRole('button', { name: 'Not now' }));

    expect(banner()).not.toBeInTheDocument();
  });

  it('goes away when the address was confirmed in another tab', async () => {
    const backend = mockAuthBackend({ signedIn: true, user: unverified });
    renderApp(SHELL_PAGE);
    await screen.findByRole('region', { name: 'Confirm your email address' });

    backend.user.email_verified_at = '2026-11-30T10:00:00Z';
    focusManager.setFocused(false);
    focusManager.setFocused(true); // back from the tab that opened the link

    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    expect(backend.calls).toContain('get-me');
  });

  it('goes away if the server says the address is already confirmed', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ signedIn: true, user: unverified });
    renderApp(SHELL_PAGE);
    const resend = await screen.findByRole('button', { name: 'Send a new link' });

    backend.user.email_verified_at = '2026-11-30T10:00:00Z';
    await user.click(resend); // 409

    await waitFor(() => expect(banner()).not.toBeInTheDocument());
  });
});
