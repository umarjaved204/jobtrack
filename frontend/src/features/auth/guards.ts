import type { QueryClient } from '@tanstack/react-query';
import { type LoaderFunctionArgs, redirect } from 'react-router';

import { safeNextPath } from '@/lib/safe-next-path';
import type { User } from '@/types/auth';

import { sessionQueryOptions } from './api';

/**
 * How long the sign-in pages wait for the session check before opening anyway. On a sleeping
 * server it takes a minute, and a click on "Try the demo" would seem to do nothing.
 */
export const SESSION_CHECK_GRACE_MS = 1_000;

/** Loader data of the sign-in pages: the check, if it's still running when they open. */
export type SignedInCheck = { lateUser: Promise<User | null> | null };

/**
 * Route loaders that gate pages on the session. They run before anything renders, so a
 * protected page never flashes for a signed-out visitor (and vice versa for /login).
 */
export function createAuthGuards(queryClient: QueryClient) {
  const loadUser = () => queryClient.ensureQueryData(sessionQueryOptions);

  return {
    /** Protected layout: anonymous visitors go to /login, remembering where they were. */
    async requireUser({ request }: LoaderFunctionArgs) {
      const user = await loadUser(); // network errors propagate to the error boundary
      if (!user) {
        const { pathname, search } = new URL(request.url);
        throw redirect(`/login?next=${encodeURIComponent(pathname + search)}`);
      }
      return null;
    },

    /**
     * /login, /register and /demo: signed-in users skip straight to their destination. If the
     * check is slow the page opens first, and `SignedInRedirect` acts on the late answer.
     */
    async redirectIfSignedIn({ request }: LoaderFunctionArgs): Promise<SignedInCheck> {
      // If the API is unreachable, still show the form (it reports the error on submit).
      const check = loadUser().catch(() => null);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), SESSION_CHECK_GRACE_MS);
      });
      const user = await Promise.race([check, grace]);
      clearTimeout(timer);
      if (user === 'late') return { lateUser: check };
      if (user) throw redirect(safeNextPath(new URL(request.url).searchParams.get('next')));
      return { lateUser: null };
    },
  };
}
