// Before anything else: the app's shared vector store looks for IndexedDB on first use.
import 'fake-indexeddb/auto';

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';

import { session } from '@/lib/api/session';
import { emptyAnalytics, mockAnalyticsBackend } from '@/test/fake-analytics';
import { mockApplicationsBackend } from '@/test/fake-applications';
import { authResponse, demoUser, mockAuthBackend, server, testUser } from '@/test/msw';
import { findPageHeading, renderApp } from '@/test/render-app';

const HERO = 'Every application, on the record.';
const TRY_DEMO = 'Try the demo, no sign-up';

beforeEach(() => {
  mockAnalyticsBackend(emptyAnalytics());
  mockApplicationsBackend({ applications: [] });
});

const demoBanner = () => screen.queryByRole('region', { name: 'Demo account' });

/** POST /auth/demo answers with this error until `server.use` replaces it. */
function demoFails(status: number, detail: string, headers?: Record<string, string>) {
  server.use(
    http.post('/api/v1/auth/demo', () => HttpResponse.json({ detail }, { status, headers })),
  );
}

describe('starting the demo', () => {
  it('opens the visitor’s own dashboard from the landing page', async () => {
    const backend = mockAuthBackend();
    const user = userEvent.setup();
    const app = renderApp('/');
    await findPageHeading(HERO);

    await user.click(screen.getByRole('link', { name: TRY_DEMO }));

    await findPageHeading('Dashboard');
    expect(app.location()).toBe('/dashboard');
    expect(backend.calls.filter((call) => call === 'demo')).toHaveLength(1);
    expect(demoBanner()).toHaveTextContent(
      /Demo account\. Your changes are deleted after 24 hours/,
    );
  });

  it('says what is happening while the server works', async () => {
    mockAuthBackend();
    let reached = false;
    let finish = () => {};
    server.use(
      http.post('/api/v1/auth/demo', async () => {
        reached = true;
        await new Promise<void>((resolve) => (finish = resolve));
        return HttpResponse.json(authResponse(demoUser), { status: 201 });
      }),
    );
    renderApp('/demo');

    await findPageHeading('Setting up your demo');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Filling your demo takes up to 20 seconds',
    );

    await waitFor(() => expect(reached).toBe(true));
    act(() => finish());
    await findPageHeading('Dashboard');
  });

  it('creates one account under StrictMode, which mounts twice', async () => {
    const backend = mockAuthBackend();
    renderApp('/demo', { strict: true });

    await findPageHeading('Dashboard');
    expect(backend.calls.filter((call) => call === 'demo')).toHaveLength(1);
  });

  it('never replaces a signed-in visitor’s session', async () => {
    const backend = mockAuthBackend({ signedIn: true });
    const app = renderApp('/demo');

    await findPageHeading('Dashboard');
    expect(app.location()).toBe('/dashboard');
    expect(backend.calls).not.toContain('demo');
  });

  it('ignores a late answer once the visitor has left the page', async () => {
    mockAuthBackend();
    let reached = false;
    let finish = () => {};
    server.use(
      http.post('/api/v1/auth/demo', async () => {
        reached = true;
        await new Promise<void>((resolve) => (finish = resolve));
        return HttpResponse.json(authResponse(demoUser), { status: 201 });
      }),
    );
    const app = renderApp('/demo');
    await waitFor(() => expect(reached).toBe(true));

    await act(() => app.router.navigate('/login'));
    await findPageHeading('Sign in');
    await act(async () => {
      finish();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(session.getAccessToken()).toBeNull();
    expect(app.location()).toBe('/login');
  });
});

describe('when the demo can’t start', () => {
  it('explains a full demo, and tries again on request', async () => {
    const full = 'The demo is full right now. Please try again shortly, or create a free account.';
    mockAuthBackend();
    demoFails(503, full, { 'Retry-After': '5400' });
    const user = userEvent.setup();
    renderApp('/demo');

    await findPageHeading('The demo didn’t start');
    expect(screen.getByRole('alert')).toHaveTextContent(full);
    expect(screen.getByRole('link', { name: 'Create a free account' })).toHaveAttribute(
      'href',
      '/register',
    );

    mockAuthBackend(); // a place is free again
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await findPageHeading('Dashboard');
  });

  it('says how long the per-network limit lasts, without a pointless retry', async () => {
    mockAuthBackend();
    demoFails(429, 'Too many attempts, please try again later', { 'Retry-After': '18000' });
    renderApp('/demo');

    await findPageHeading('The demo didn’t start');
    expect(screen.getByRole('alert')).toHaveTextContent('Try again in 5 hours.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('isn’t offered where the server has it switched off', async () => {
    mockAuthBackend({ demoAccounts: false });
    renderApp('/');
    await findPageHeading(HERO);

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: TRY_DEMO })).not.toBeInTheDocument(),
    );
  });
});

describe('inside a demo account', () => {
  it('shows the demo banner, and never asks to confirm an email', async () => {
    mockAuthBackend({ signedIn: true, user: demoUser });
    renderApp('/dashboard');
    await findPageHeading('Dashboard');

    expect(
      within(screen.getByRole('region', { name: 'Demo account' })).getByText(/:05/),
    ).toHaveAttribute('datetime', demoUser.expires_at);
    expect(
      screen.queryByRole('region', { name: 'Confirm your email address' }),
    ).not.toBeInTheDocument();
  });

  it('has no demo banner for a real account', async () => {
    mockAuthBackend({ signedIn: true });
    renderApp('/dashboard');
    await findPageHeading('Dashboard');
    expect(demoBanner()).not.toBeInTheDocument();
  });

  it('deletes the account without typing its random address', async () => {
    const backend = mockAuthBackend({ signedIn: true, user: demoUser });
    const user = userEvent.setup();
    const app = renderApp('/settings');
    await findPageHeading('Settings');
    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
      'A placeholder: demo accounts have no real address and get no email.',
    );

    await user.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete your account?' });
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }));

    await waitFor(() => expect(app.location()).toBe('/login?reason=deleted'));
    expect(backend.calls).toContain('delete-me');
  });

  it.each(['logout', 'expired'] as const)(
    'says the demo has ended after %s, instead of asking to sign in again',
    async (reason) => {
      const backend = mockAuthBackend({ signedIn: true, user: demoUser });
      const app = renderApp('/dashboard');
      await findPageHeading('Dashboard');

      backend.signedIn = false;
      act(() => session.end(reason));

      await findPageHeading('Sign in');
      expect(app.location()).toBe('/login?reason=demo-ended');
      expect(screen.getByRole('status')).toHaveTextContent('Your demo has ended.');
      expect(screen.getByRole('link', { name: 'try the demo' })).toHaveAttribute('href', '/demo');
    },
  );

  it('keeps the ordinary messages for real accounts', async () => {
    const backend = mockAuthBackend({ signedIn: true, user: testUser });
    const app = renderApp('/dashboard');
    await findPageHeading('Dashboard');
    backend.signedIn = false;
    act(() => session.end('expired'));
    await findPageHeading('Sign in');
    expect(app.location()).toBe('/login?reason=expired&next=%2Fdashboard');
  });
});
