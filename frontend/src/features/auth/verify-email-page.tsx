import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { LoadError } from '@/components/load-error';
import { Loading } from '@/components/loading';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isApiError } from '@/lib/api/errors';

import { markEmailVerified, sessionQueryOptions, verifyEmail } from './api';
import { AuthPageHeader } from './auth-page-parts';
import { useCurrentUser, useEmailDelivery, useResendVerification } from './hooks';
import { resendErrorMessage, tokenFromHash, waitPhrase } from './verification';

const BROKEN_LINK = 'This link is invalid or has expired. Ask for a new one.';

/**
 * Where the emailed verification link lands (`/verify-email#token=…`). The token is in the
 * fragment, so it never reaches a server log; the page reads it once, removes it from the
 * address bar (and so from history), and POSTs it. Opening the link signed out, or in
 * another browser, works too. Mail scanners rarely run JavaScript, so confirming on load is
 * an accepted trade-off (ADR 0002); the password-reset page waits for a submit instead.
 */
function VerifyEmailPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Read once: the fragment is gone after the first effect.
  const [token] = useState(() => tokenFromHash(location.hash));
  const verify = useMutation({
    mutationFn: verifyEmail,
    onSuccess: async () => {
      // The session check runs alongside; let it settle so it can't overwrite the change.
      await queryClient.ensureQueryData(sessionQueryOptions).catch(() => null);
      markEmailVerified(queryClient);
    },
  });
  const { mutate } = verify;
  const started = useRef(false);

  useEffect(() => {
    if (location.hash) {
      // React Router's own replace (history.replaceState underneath) keeps its state in step.
      void navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, preventScrollReset: true },
      );
    }
  }, [location.hash, location.pathname, location.search, navigate]);

  useEffect(() => {
    // Once per page: StrictMode runs effects twice, and a second POST would find the
    // token spent and report a broken link.
    if (token && !started.current) {
      started.current = true;
      mutate(token);
    }
  }, [token, mutate]);

  return (
    <>
      {/* Belt and braces: the token is never in a URL a request could leak, but this page
          shouldn't send a Referer anywhere either. React hoists it into <head>. */}
      <meta name="referrer" content="no-referrer" />
      {!token ? (
        <BrokenLink detail={BROKEN_LINK} />
      ) : verify.isSuccess ? (
        <Confirmed />
      ) : verify.isError ? (
        <VerifyFailed error={verify.error} onRetry={() => mutate(token)} />
      ) : (
        <Loading label="Confirming your email address">
          <Skeleton className="h-12 w-3/4" />
          <Skeleton className="mt-4 h-5 w-full" />
        </Loading>
      )}
    </>
  );
}

function Confirmed() {
  const user = useCurrentUser();
  return (
    <>
      <AuthPageHeader
        title="Email confirmed"
        description="Thanks: your email address is confirmed."
      />
      <Button asChild className="mt-8">
        {user ? <Link to="/dashboard">Open your dashboard</Link> : <Link to="/login">Sign in</Link>}
      </Button>
    </>
  );
}

function VerifyFailed({ error, onRetry }: { error: Error; onRetry: () => void }) {
  if (isApiError(error) && error.status === 400) return <BrokenLink detail={error.detail} />;
  if (isApiError(error) && error.status === 429) {
    return (
      <BrokenLink
        detail={`Too many tries from this network. Open the link again ${waitPhrase(error.retryAfterSeconds ?? 60)}.`}
      />
    );
  }
  // Unreachable server or a 5xx: the token wasn't spent, so trying again is safe.
  return (
    <>
      <AuthPageHeader title="Confirm your email" description="We couldn’t confirm it just now." />
      <LoadError error={error} onRetry={onRetry} className="mt-6" />
    </>
  );
}

function BrokenLink({ detail }: { detail: string }) {
  const user = useCurrentUser();
  const emailDelivery = useEmailDelivery();
  return (
    <>
      <AuthPageHeader title="This link doesn’t work" description={detail} />
      <div className="mt-8">
        {user?.email_verified_at ? (
          <>
            <p>Your email address is already confirmed.</p>
            <Button asChild className="mt-4">
              <Link to="/dashboard">Open your dashboard</Link>
            </Button>
          </>
        ) : user && emailDelivery ? (
          <ResendLink email={user.email} />
        ) : user ? (
          <Button asChild>
            <Link to="/dashboard">Open your dashboard</Link>
          </Button>
        ) : (
          <>
            <p className="text-muted-foreground">
              Sign in to ask for a new link: it’s at the top of every page until your address is
              confirmed.
            </p>
            <Button asChild className="mt-4">
              <Link to="/login">Sign in</Link>
            </Button>
          </>
        )}
      </div>
    </>
  );
}

function ResendLink({ email }: { email: string }) {
  const resend = useResendVerification();
  const outcome = resend.isSuccess
    ? `We’ve sent a new link to ${email}.`
    : resend.isError
      ? resendErrorMessage(resend.error)
      : '';
  return (
    <>
      <Button disabled={resend.isPending || resend.isSuccess} onClick={() => resend.mutate()}>
        {resend.isPending ? 'Sending…' : 'Send a new link'}
      </Button>
      <p role="status" className="mt-4 empty:hidden">
        {outcome}
      </p>
    </>
  );
}

export { VerifyEmailPage };
