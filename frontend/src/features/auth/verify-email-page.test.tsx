import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { describe, expect, it } from 'vitest';

import { INVALID_LINK_DETAIL, mockAuthBackend, server, testUser } from '@/test/msw';
import { findPageHeading, renderApp } from '@/test/render-app';

const unverified = { ...testUser, email_verified_at: null };

describe('verify email page', () => {
  it('confirms the address on load, once, and removes the token from the address', async () => {
    const backend = mockAuthBackend({ verifyTokens: ['tok-1'] });
    const app = renderApp('/verify-email#token=tok-1', { strict: true });

    await findPageHeading('Email confirmed');
    expect(backend.calls.filter((call) => call === 'verify-email')).toHaveLength(1);
    expect(app.router.state.location.hash).toBe('');
    expect(app.location()).toBe('/verify-email');
    expect(backend.user.email_verified_at).not.toBeNull();
    // Signed out (the link opened in another browser): offer to sign in.
    expect(await screen.findByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  it('asks the browser not to send a Referer from this page', async () => {
    mockAuthBackend({ verifyTokens: ['tok-1'] });
    renderApp('/verify-email#token=tok-1');

    await findPageHeading('Email confirmed');
    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute(
      'content',
      'no-referrer',
    );
  });

  it('marks the signed-in user as confirmed, so the banner is gone on the dashboard', async () => {
    mockAuthBackend({ signedIn: true, user: unverified, verifyTokens: ['tok-1'] });
    const app = renderApp('/verify-email#token=tok-1');

    await findPageHeading('Email confirmed');
    await waitFor(() =>
      expect(app.queryClient.getQueryData(['session'])).toMatchObject({
        email_verified_at: expect.any(String) as unknown,
      }),
    );
    expect(await screen.findByRole('link', { name: 'Open your dashboard' })).toHaveAttribute(
      'href',
      '/dashboard',
    );
  });

  it('explains a spent or expired link and, signed out, points to sign in', async () => {
    mockAuthBackend();
    renderApp('/verify-email#token=spent');

    await findPageHeading('This link doesn’t work');
    expect(screen.getByText(INVALID_LINK_DETAIL)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('sends nothing when the address has no token', async () => {
    const backend = mockAuthBackend();
    renderApp('/verify-email');

    await findPageHeading('This link doesn’t work');
    expect(backend.calls).not.toContain('verify-email');
  });

  it('lets a signed-in user ask for a new link from a broken one', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ signedIn: true, user: unverified });
    renderApp('/verify-email#token=spent');

    await findPageHeading('This link doesn’t work');
    await user.click(await screen.findByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      `We’ve sent a new link to ${testUser.email}.`,
    );
    expect(backend.resends).toBe(1);
  });

  it('says so when a signed-in user is already confirmed', async () => {
    mockAuthBackend({ signedIn: true });
    renderApp('/verify-email#token=spent');

    await findPageHeading('This link doesn’t work');
    expect(await screen.findByText('Your email address is already confirmed.')).toBeInTheDocument();
  });

  it('offers a retry when the server can’t be reached (the token isn’t spent)', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ verifyTokens: ['tok-1'] });
    server.use(http.post('/api/v1/auth/verify-email', () => HttpResponse.error(), { once: true }));
    renderApp('/verify-email#token=tok-1');

    await findPageHeading('Confirm your email');
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await findPageHeading('Email confirmed');
    expect(backend.user.email_verified_at).not.toBeNull();
  });

  it('says when to try again after too many attempts', async () => {
    mockAuthBackend();
    server.use(
      http.post('/api/v1/auth/verify-email', () =>
        HttpResponse.json(
          { detail: 'Too many attempts, please try again later' },
          { status: 429, headers: { 'Retry-After': '45' } },
        ),
      ),
    );
    renderApp('/verify-email#token=tok-1');

    await findPageHeading('This link doesn’t work');
    expect(
      screen.getByText('Too many tries from this network. Open the link again in a minute.'),
    ).toBeInTheDocument();
  });
});
