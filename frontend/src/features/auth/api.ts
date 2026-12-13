import { type QueryClient, queryOptions } from '@tanstack/react-query';

import { api } from '@/lib/api/client';
import { isUnreachable } from '@/lib/api/errors';
import { session } from '@/lib/api/session';
import { accentColors, type AccentColor } from '@/lib/palette';
import { setAccent, setTheme } from '@/lib/theme';
import type { AuthConfig, AuthResponse, User } from '@/types/auth';

export type Credentials = { email: string; password: string };
export type Registration = Credentials & { full_name: string };

export const sessionQueryKey = ['session'] as const;

/**
 * The signed-in user, or `null` when anonymous. Loaded once per tab by swapping the
 * refresh cookie for an access token (one call: /auth/refresh returns the user too), then
 * kept up to date by sign-in / profile updates. Never refetched in the background.
 * Network/server errors reject (they are not "signed out").
 */
export const sessionQueryOptions = queryOptions({
  queryKey: sessionQueryKey,
  queryFn: async (): Promise<User | null> => {
    const result = await session.refresh();
    if (result) applyProfileTheme(result.user);
    return result?.user ?? null;
  },
  staleTime: Infinity,
  gcTime: Infinity,
  retry: false,
});

/**
 * The account's theme and accent win once signed in. setTheme/setAccent also write the
 * localStorage cache that index.html applies before React mounts, so the next cold load
 * shows the right theme before the session is restored. (Only these two values are cached.)
 */
export function applyProfileTheme(user: Pick<User, 'theme' | 'accent'>) {
  setTheme(user.theme);
  if (accentColors.includes(user.accent as AccentColor)) setAccent(user.accent as AccentColor);
}

function establishSession(queryClient: QueryClient, response: AuthResponse) {
  session.start(response);
  applyProfileTheme(response.user);
  queryClient.setQueryData(sessionQueryKey, response.user);
  return response.user;
}

/**
 * The session check's answer, awaited before starting another session. The sign-in pages can
 * open before it arrives (guards.ts), and a late "nobody is signed in" would overwrite the new
 * user. It also means the server is awake when an account is created, so that request isn't
 * left hanging. Rejects only if the server can't be reached: the next call couldn't either.
 */
async function finishSessionCheck(queryClient: QueryClient): Promise<User | null> {
  try {
    return await queryClient.ensureQueryData(sessionQueryOptions);
  } catch (error) {
    if (isUnreachable(error)) throw error;
    return null;
  }
}

export async function signIn(queryClient: QueryClient, credentials: Credentials) {
  await finishSessionCheck(queryClient);
  return establishSession(queryClient, await api.post<AuthResponse>('/auth/login', credentials));
}

export async function signUp(queryClient: QueryClient, registration: Registration) {
  await finishSessionCheck(queryClient);
  return establishSession(
    queryClient,
    await api.post<AuthResponse>('/auth/register', registration),
  );
}

/**
 * Create a temporary demo account and sign in to it. The empty object matters: the server
 * only takes JSON here, so other sites can't post to it (ADR 0002 "Demo accounts").
 * A visitor who turns out to be signed in keeps their own session.
 */
export async function startDemo(queryClient: QueryClient, signal?: AbortSignal) {
  const signedIn = await finishSessionCheck(queryClient);
  signal?.throwIfAborted();
  if (signedIn) return signedIn;
  return establishSession(queryClient, await api.post<AuthResponse>('/auth/demo', {}, { signal }));
}

/**
 * Revoke the refresh token server-side, then end the session locally. The local sign-out
 * happens even if the request fails (offline): the user asked to leave. The sign-out
 * handler clears cached data and navigates to /login.
 */
export async function signOut() {
  try {
    await api.post('/auth/logout');
  } catch {
    // Server unreachable: the refresh cookie survives until it expires or is next used.
  } finally {
    session.end('logout');
  }
}

/**
 * Permanently deletes the account (the server cascades every row and clears the refresh
 * cookie), then ends the session: the sign-out handler clears cached data, this browser's
 * match vectors and other tabs, and shows the login page.
 */
export async function deleteAccount() {
  await api.delete('/users/me');
  session.end('deleted');
}

/** What this server offers (email or not). Public, and fixed for the server's lifetime. */
export const authConfigQueryOptions = queryOptions({
  queryKey: ['auth-config'],
  queryFn: () => api.get<AuthConfig>('/auth/config'),
  staleTime: Infinity,
  gcTime: Infinity,
});

/**
 * The account as the server has it now. Only the banner reads it, to notice a confirmation
 * made in another tab or browser (the session copy never refetches).
 */
export const accountQueryKey = ['account'] as const;
export const fetchAccount = () => api.get<User>('/users/me');

/** POST only: opening the emailed link never spends the token (ADR 0002). */
export function verifyEmail(token: string) {
  return api.post('/auth/verify-email', { token });
}

export function resendVerificationEmail() {
  return api.post('/auth/verify-email/resend');
}

/** Mark the signed-in user (if any) as confirmed, without another round trip. */
export function markEmailVerified(queryClient: QueryClient, at: string = new Date().toISOString()) {
  queryClient.setQueryData<User | null>(sessionQueryKey, (user) =>
    user && !user.email_verified_at ? { ...user, email_verified_at: at } : user,
  );
}

/** Same answer whether or not an account uses `email` (no account enumeration). */
export function requestPasswordReset(email: string) {
  return api.post('/auth/password-reset', { email });
}

/** POST only, and only with the new password: opening the link spends nothing. */
export function confirmPasswordReset(token: string, password: string) {
  return api.post('/auth/password-reset/confirm', { token, password });
}

export function updateProfile(patch: Partial<Pick<User, 'full_name' | 'theme' | 'accent'>>) {
  return api.patch<User>('/users/me', patch);
}
