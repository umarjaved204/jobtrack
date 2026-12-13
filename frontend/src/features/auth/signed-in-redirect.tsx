import { useEffect } from 'react';
import { Outlet, useLoaderData, useNavigate, useSearchParams } from 'react-router';

import { safeNextPath } from '@/lib/safe-next-path';

import type { SignedInCheck } from './guards';

/**
 * Around the sign-in pages. When the session check outlasted the guard (a sleeping server),
 * they opened without its answer: forward the visitor if it turns out they're signed in.
 */
function SignedInRedirect() {
  const { lateUser } = useLoaderData<SignedInCheck>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));

  useEffect(() => {
    let left = false;
    void lateUser?.then((user) => {
      if (user && !left) void navigate(next, { replace: true });
    });
    return () => {
      left = true;
    };
  }, [lateUser, navigate, next]);

  return <Outlet />;
}

export { SignedInRedirect };
