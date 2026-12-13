// A sleeping server (lib/api/wake.ts) as a visitor meets it: pages still open, the wait is
// explained where someone is waiting, and nothing runs twice or replaces a session.
import 'fake-indexeddb/auto';

import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_REFRESH_COOKIE_DETAIL } from '@/lib/api/session';
import { SLOW_AFTER_MS } from '@/lib/api/wake';
import { emptyAnalytics, mockAnalyticsBackend } from '@/test/fake-analytics';
import { mockApplicationsBackend } from '@/test/fake-applications';
import { authResponse, mockAuthBackend, server, TEST_PASSWORD, testUser } from '@/test/msw';
import { findPageHeading, renderApp } from '@/test/render-app';

const HERO = 'Every application, on the record.';
const NOTICE = /Waking the server up\./;

/** The first requests are held, as a host starting the API does, until `wake()`. */
function asleep({ signedIn = false } = {}) {
  let wake = () => {};
  const awake = new Promise<void>((resolve) => (wake = resolve));
  server.use(
    http.get('/api/v1/auth/config', async () => {
      await awake;
      return HttpResponse.json({ email_delivery: false, demo_accounts: true });
    }),
    http.post('/api/v1/auth/refresh', async () => {
      await awake;
      return signedIn
        ? HttpResponse.json(authResponse(testUser, 'at-refresh'))
        : HttpResponse.json({ detail: NO_REFRESH_COOKIE_DETAIL }, { status: 401 });
    }),
  );
  return () => act(() => wake());
}

const passTime = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  mockAnalyticsBackend(emptyAnalytics());
  mockApplicationsBackend({ applications: [] });
  // Real time still passes (MSW and lazy chunks need it); tests jump over the long waits.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => void vi.useRealTimers());

const typist = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

describe('while the server wakes', () => {
  it('leaves someone reading the landing page in peace', async () => {
    mockAuthBackend();
    const wake = asleep();
    renderApp('/');
    await findPageHeading(HERO);
    await screen.findByLabelText('Email');

    await passTime(SLOW_AFTER_MS * 2);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    wake();
  });

  it('opens the demo page at once, explains the wait, and creates one account', async () => {
    const backend = mockAuthBackend();
    const wake = asleep();
    const user = typist();
    renderApp('/');
    await findPageHeading(HERO);

    await user.click(screen.getByRole('link', { name: 'Try the demo, no sign-up' }));
    await findPageHeading('Setting up your demo');
    await passTime(SLOW_AFTER_MS);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(backend.calls).not.toContain('demo'); // not before we know who is asking

    wake();
    await findPageHeading('Dashboard');
    expect(backend.calls.filter((call) => call === 'demo')).toHaveLength(1);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('keeps a signed-in visitor’s session when they open /demo', async () => {
    const backend = mockAuthBackend();
    const wake = asleep({ signedIn: true });
    const app = renderApp('/demo');
    await findPageHeading('Setting up your demo');

    wake();
    await findPageHeading('Dashboard');
    expect(app.queryClient.getQueryData(['session'])).toMatchObject({ email: testUser.email });
    expect(backend.calls).not.toContain('demo');
  });

  it('opens the sign-in form, and signs in once the server is up', async () => {
    const backend = mockAuthBackend();
    const wake = asleep();
    const user = typist();
    const app = renderApp('/login?next=%2Fcalendar');
    await findPageHeading('Sign in');
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Email'), testUser.email);
    await user.type(screen.getByLabelText('Password'), TEST_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await passTime(SLOW_AFTER_MS);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(backend.calls).not.toContain('login');

    wake();
    await findPageHeading('Calendar');
    // The late "nobody is signed in" didn't overwrite the new user.
    expect(app.queryClient.getQueryData(['session'])).toMatchObject({ email: testUser.email });
  });

  it('forwards a visitor who turns out to be signed in, to ?next', async () => {
    mockAuthBackend();
    const wake = asleep({ signedIn: true });
    const app = renderApp('/login?next=%2Fcalendar');
    await findPageHeading('Sign in');

    wake();
    await findPageHeading('Calendar');
    expect(app.location()).toBe('/calendar');
  });

  it('does not forward a visitor who has moved on', async () => {
    mockAuthBackend();
    const wake = asleep({ signedIn: true });
    const app = renderApp('/login');
    await findPageHeading('Sign in');
    await act(() => app.router.navigate('/'));
    await findPageHeading(HERO);

    wake();
    await screen.findByRole('complementary', { name: 'Welcome back' });
    expect(app.location()).toBe('/');
  });

  it('explains the wait when a bookmarked page loads', async () => {
    mockAuthBackend();
    const wake = asleep({ signedIn: true });
    renderApp('/calendar');
    await screen.findByText('Loading JobTrack');
    await passTime(SLOW_AFTER_MS);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();

    wake();
    await findPageHeading('Calendar');
    await waitFor(() => expect(screen.queryByText(NOTICE)).not.toBeInTheDocument());
  });
});
