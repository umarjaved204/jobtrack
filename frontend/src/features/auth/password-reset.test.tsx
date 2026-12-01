import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { describe, expect, it } from 'vitest';

import { mockApplicationsBackend } from '@/test/fake-applications';
import { INVALID_LINK_DETAIL, mockAuthBackend, server, TEST_PASSWORD, testUser } from '@/test/msw';
import { findPageHeading, renderApp } from '@/test/render-app';

const NEW_PASSWORD = 'harbour lights at dusk';

describe('“Forgot your password?” link', () => {
  it('is on the sign-in form when the server sends email', async () => {
    mockAuthBackend();
    renderApp('/login');

    await findPageHeading('Sign in');
    expect(await screen.findByRole('link', { name: 'Forgot your password?' })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
  });

  it('is absent when it doesn’t', async () => {
    const backend = mockAuthBackend({ emailDelivery: false });
    renderApp('/login');

    await findPageHeading('Sign in');
    await waitFor(() => expect(backend.calls).toContain('config'));
    expect(screen.queryByRole('link', { name: 'Forgot your password?' })).not.toBeInTheDocument();
  });
});

describe('forgot password page', () => {
  it('checks the address before sending anything', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend();
    renderApp('/forgot-password');

    await findPageHeading('Reset your password');
    await user.type(screen.getByLabelText('Email'), 'not an address');
    await user.click(screen.getByRole('button', { name: 'Send the link' }));

    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
      'Enter a valid email address, like name@example.com',
    );
    expect(backend.resetRequests).toEqual([]);
  });

  it('answers the same way for any address, without saying if an account exists', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend();
    renderApp('/forgot-password');

    await findPageHeading('Reset your password');
    await user.type(screen.getByLabelText('Email'), testUser.email);
    await user.click(screen.getByRole('button', { name: 'Send the link' }));

    await findPageHeading('Check your inbox');
    expect(screen.getByRole('status')).toHaveTextContent(
      `If an account uses ${testUser.email}, we’ve sent it a link to choose a new password. The link works once and expires after 30 minutes.`,
    );
    expect(backend.resetRequests).toEqual([testUser.email]);

    // "Ask again" goes back to the form.
    await user.click(screen.getByRole('button', { name: 'Ask again' }));
    await findPageHeading('Reset your password');
  });

  it('says how long to wait after too many requests', async () => {
    const user = userEvent.setup();
    mockAuthBackend();
    server.use(
      http.post('/api/v1/auth/password-reset', () =>
        HttpResponse.json(
          { detail: 'Too many attempts, please try again later' },
          { status: 429, headers: { 'Retry-After': '30' } },
        ),
      ),
    );
    renderApp('/forgot-password');

    await findPageHeading('Reset your password');
    await user.type(screen.getByLabelText('Email'), testUser.email);
    await user.click(screen.getByRole('button', { name: 'Send the link' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts, please try again later',
    );
    expect(screen.getByRole('button', { name: /try again in \d+s/i })).toBeDisabled();
  });

  it('explains that passwords can’t be reset when the server sends no email', async () => {
    mockAuthBackend({ emailDelivery: false });
    renderApp('/forgot-password');

    expect(
      await screen.findByText(
        'This server doesn’t send email, so passwords can’t be reset by email here.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
  });
});

describe('reset password page', () => {
  it('sends nothing on load and removes the token from the address', async () => {
    const backend = mockAuthBackend({ resetTokens: ['reset-1'] });
    const app = renderApp('/reset-password#token=reset-1', { strict: true });

    await findPageHeading('Choose a new password');
    expect(app.router.state.location.hash).toBe('');
    expect(backend.calls).not.toContain('password-reset-confirm');
    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute(
      'content',
      'no-referrer',
    );
  });

  it('sets the new password, then asks the user to sign in with it', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ resetTokens: ['reset-1'] });
    const app = renderApp('/reset-password#token=reset-1');

    await findPageHeading('Choose a new password');
    const field = screen.getByLabelText('New password');
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    expect(field).toHaveAccessibleDescription('At least 8 characters.');
    await user.type(field, NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Save new password' }));

    await findPageHeading('Sign in');
    expect(app.location()).toBe('/login?reason=password-reset');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your password has been changed and you’ve been signed out everywhere.',
    );
    expect(backend.password).toBe(NEW_PASSWORD);

    // The old password is gone; the new one works.
    await user.type(screen.getByLabelText('Email'), testUser.email);
    await user.type(screen.getByLabelText('Password'), TEST_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password');
  });

  it('ends this tab’s session too: the server signed every device out', async () => {
    const user = userEvent.setup();
    mockAuthBackend({ signedIn: true, resetTokens: ['reset-1'] });
    mockApplicationsBackend({ applications: [] }); // the masthead counts applications
    const app = renderApp('/no-such-page');
    await findPageHeading('Stop the presses');

    await app.router.navigate('/reset-password#token=reset-1');
    await findPageHeading('Choose a new password');
    await user.type(screen.getByLabelText('New password'), NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Save new password' }));

    await findPageHeading('Sign in');
    expect(app.location()).toBe('/login?reason=password-reset');
    // Cleared, then looked up again by /login's guard: anonymous now.
    expect(app.queryClient.getQueryData(['session'])).toBeNull();
  });

  it('checks the password before sending the token', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ resetTokens: ['reset-1'] });
    renderApp('/reset-password#token=reset-1');

    await findPageHeading('Choose a new password');
    await user.type(screen.getByLabelText('New password'), 'short');
    await user.click(screen.getByRole('button', { name: 'Save new password' }));

    expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
      'At least 8 characters. Use at least 8 characters',
    );
    expect(backend.calls).not.toContain('password-reset-confirm');
  });

  it('explains a spent or expired link and offers a new one', async () => {
    const user = userEvent.setup();
    mockAuthBackend({ resetTokens: [] });
    renderApp('/reset-password#token=spent');

    await findPageHeading('Choose a new password');
    await user.type(screen.getByLabelText('New password'), NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Save new password' }));

    await findPageHeading('This link doesn’t work');
    expect(screen.getByText(INVALID_LINK_DETAIL)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
  });

  it('says the link doesn’t work straight away when it has no token', async () => {
    mockAuthBackend();
    renderApp('/reset-password');

    await findPageHeading('This link doesn’t work');
  });

  it('keeps the link usable when the server can’t be reached', async () => {
    const user = userEvent.setup();
    const backend = mockAuthBackend({ resetTokens: ['reset-1'] });
    server.use(
      http.post('/api/v1/auth/password-reset/confirm', () => HttpResponse.error(), { once: true }),
    );
    renderApp('/reset-password#token=reset-1');

    await findPageHeading('Choose a new password');
    await user.type(screen.getByLabelText('New password'), NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save new password' }));

    await findPageHeading('Sign in');
    expect(backend.password).toBe(NEW_PASSWORD);
  });
});
