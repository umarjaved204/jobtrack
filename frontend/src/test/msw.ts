import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';

import { NO_REFRESH_COOKIE_DETAIL } from '@/lib/api/session';
import type { AuthResponse, User } from '@/types/auth';

/** Realistic seed user for tests and stories. */
export const testUser: User = {
  id: '6d1f3c2e-8b7a-4e59-9c41-2a0f5e7d8b13',
  email: 'sam.okafor@example.com',
  full_name: 'Sam Okafor',
  theme: 'system',
  accent: 'vermilion',
  created_at: '2026-10-02T08:15:00Z',
  // Confirmed, so the "confirm your email" banner stays out of unrelated tests.
  email_verified_at: '2026-10-02T08:20:00Z',
  is_demo: false,
  expires_at: null,
};

/** As POST /auth/demo returns it: a random address under `.invalid`, never confirmed. */
export const demoUser: User = {
  ...testUser,
  id: '0b1c6f0e-5d0f-4d3a-9d52-7f6f0f3f8a11',
  email: 'demo-3f9a1c2b7d604e58@jobtrack.invalid',
  email_verified_at: null,
  is_demo: true,
  expires_at: '2026-12-13T14:05:00Z',
};

export const TEST_PASSWORD = 'correct horse battery';

export const authResponse = (user: User = testUser, accessToken = 'at-test'): AuthResponse => ({
  access_token: accessToken,
  token_type: 'bearer',
  expires_in: 900,
  user,
});

const anonymousRefresh = () =>
  HttpResponse.json({ detail: NO_REFRESH_COOKIE_DETAIL }, { status: 401 });

/**
 * Network for every test. Default: an anonymous visitor (no refresh cookie). Unhandled
 * requests fail the test (see setup.ts), so no test silently talks to nothing.
 */
export const server = setupServer(
  http.post('/api/v1/auth/refresh', anonymousRefresh),
  // The sign-in form asks whether to offer "Forgot your password?".
  http.get('/api/v1/auth/config', () =>
    HttpResponse.json({ email_delivery: true, demo_accounts: true }),
  ),
);

/**
 * A stateful fake of the backend's auth + profile endpoints: signing in sets the
 * "cookie", logging out clears it, PATCH /users/me requires a bearer token.
 */
/** The server's message for any unusable emailed token (app/services/email_tokens.py). */
export const INVALID_LINK_DETAIL = 'This link is invalid or has expired. Ask for a new one.';
/** Resends allowed per user per hour (RATE_LIMIT_VERIFY_RESEND_PER_USER). */
export const RESEND_LIMIT = 3;

const requireBearer = (request: Request) =>
  request.headers.get('Authorization')?.startsWith('Bearer ')
    ? null
    : HttpResponse.json({ detail: 'Not authenticated' }, { status: 401 });

export function mockAuthBackend({
  signedIn = false,
  user = testUser,
  emailDelivery = true,
  demoAccounts = true,
  verifyTokens = [],
  resetTokens = [],
}: {
  signedIn?: boolean;
  user?: User;
  /** GET /auth/config's `email_delivery`. */
  emailDelivery?: boolean;
  /** GET /auth/config's `demo_accounts`. */
  demoAccounts?: boolean;
  /** Unspent verification tokens (as if emailed); each works once. */
  verifyTokens?: string[];
  /** Unspent password-reset tokens (as if emailed); each works once. */
  resetTokens?: string[];
} = {}) {
  const state = {
    signedIn,
    user: { ...user },
    calls: [] as string[],
    emailDelivery,
    demoAccounts,
    verifyTokens: new Set(verifyTokens),
    resends: 0,
    resetTokens: new Set(resetTokens),
    /** Addresses that asked for a reset link (known or not: the answer is the same). */
    resetRequests: [] as string[],
    password: TEST_PASSWORD,
  };

  server.use(
    http.get('/api/v1/auth/config', () => {
      state.calls.push('config');
      return HttpResponse.json({
        email_delivery: state.emailDelivery,
        demo_accounts: state.demoAccounts,
      });
    }),
    http.post('/api/v1/auth/verify-email', async ({ request }) => {
      state.calls.push('verify-email');
      const { token } = (await request.json()) as { token: string };
      if (!state.verifyTokens.delete(token)) {
        return HttpResponse.json({ detail: INVALID_LINK_DETAIL }, { status: 400 });
      }
      state.user.email_verified_at ??= new Date().toISOString();
      return new HttpResponse(null, { status: 204 });
    }),
    http.post('/api/v1/auth/verify-email/resend', ({ request }) => {
      state.calls.push('resend');
      const unauthorized = requireBearer(request);
      if (unauthorized) return unauthorized;
      if (!state.emailDelivery) {
        return HttpResponse.json(
          { detail: 'Email isn’t available on this server' },
          { status: 503 },
        );
      }
      if (state.user.email_verified_at) {
        return HttpResponse.json(
          { detail: 'Your email address is already confirmed' },
          { status: 409 },
        );
      }
      if (state.resends >= RESEND_LIMIT) {
        return HttpResponse.json(
          { detail: 'Too many attempts, please try again later' },
          { status: 429, headers: { 'Retry-After': '1500' } },
        );
      }
      state.resends += 1;
      return HttpResponse.json(null, { status: 202 });
    }),
    http.post('/api/v1/auth/password-reset', async ({ request }) => {
      state.calls.push('password-reset');
      if (!state.emailDelivery) {
        return HttpResponse.json(
          { detail: 'Email isn’t available on this server' },
          { status: 503 },
        );
      }
      const { email } = (await request.json()) as { email: string };
      state.resetRequests.push(email.toLowerCase());
      return HttpResponse.json(null, { status: 202 });
    }),
    http.post('/api/v1/auth/password-reset/confirm', async ({ request }) => {
      state.calls.push('password-reset-confirm');
      const { token, password } = (await request.json()) as { token: string; password: string };
      if (password.length < 8) {
        return HttpResponse.json(
          {
            detail: [
              {
                type: 'string_too_short',
                loc: ['body', 'password'],
                msg: 'String should have at least 8 characters',
              },
            ],
          },
          { status: 422 },
        );
      }
      if (!state.resetTokens.delete(token)) {
        return HttpResponse.json({ detail: INVALID_LINK_DETAIL }, { status: 400 });
      }
      state.password = password;
      state.signedIn = false; // every session revoked, this browser's cookie cleared
      state.user.email_verified_at ??= new Date().toISOString();
      return new HttpResponse(null, { status: 204 });
    }),
    http.get('/api/v1/users/me', ({ request }) => {
      state.calls.push('get-me');
      return requireBearer(request) ?? HttpResponse.json(state.user);
    }),
    http.post('/api/v1/auth/refresh', () => {
      state.calls.push('refresh');
      return state.signedIn
        ? HttpResponse.json(authResponse(state.user, 'at-refresh'))
        : anonymousRefresh();
    }),
    http.post('/api/v1/auth/login', async ({ request }) => {
      state.calls.push('login');
      const body = (await request.json()) as { email: string; password: string };
      if (body.email !== state.user.email || body.password !== state.password) {
        return HttpResponse.json({ detail: 'Incorrect email or password' }, { status: 401 });
      }
      state.signedIn = true;
      return HttpResponse.json(authResponse(state.user, 'at-login'));
    }),
    http.post('/api/v1/auth/register', async ({ request }) => {
      state.calls.push('register');
      const body = (await request.json()) as { email: string; full_name: string };
      if (body.email === state.user.email) {
        return HttpResponse.json(
          { detail: 'An account with this email already exists' },
          { status: 409 },
        );
      }
      state.user = { ...state.user, email: body.email, full_name: body.full_name };
      state.signedIn = true;
      return HttpResponse.json(authResponse(state.user, 'at-register'), { status: 201 });
    }),
    http.post('/api/v1/auth/demo', async ({ request }) => {
      state.calls.push('demo');
      // JSON only, as the real endpoint.
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) {
        return HttpResponse.json({ detail: [] }, { status: 422 });
      }
      await request.json();
      state.user = { ...demoUser };
      state.signedIn = true;
      return HttpResponse.json(authResponse(state.user, 'at-demo'), { status: 201 });
    }),
    http.post('/api/v1/auth/logout', () => {
      state.calls.push('logout');
      state.signedIn = false;
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete('/api/v1/users/me', ({ request }) => {
      state.calls.push('delete-me');
      if (!request.headers.get('Authorization')?.startsWith('Bearer ')) {
        return HttpResponse.json({ detail: 'Not authenticated' }, { status: 401 });
      }
      state.signedIn = false; // the server clears the refresh cookie
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch('/api/v1/users/me', async ({ request }) => {
      state.calls.push('patch-me');
      if (!request.headers.get('Authorization')?.startsWith('Bearer ')) {
        return HttpResponse.json({ detail: 'Not authenticated' }, { status: 401 });
      }
      state.user = { ...state.user, ...((await request.json()) as Partial<User>) };
      return HttpResponse.json(state.user);
    }),
  );
  return state;
}
