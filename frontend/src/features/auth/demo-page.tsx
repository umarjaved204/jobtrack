import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { ServerWakingNotice } from '@/components/server-waking-notice';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatWait } from '@/hooks/use-countdown';
import { isApiError } from '@/lib/api/errors';
import { useServerWaking } from '@/lib/api/wake';

import { AuthPageHeader } from './auth-page-parts';
import { useStartDemo } from './hooks';

/**
 * `/demo`: creates the visitor's own temporary account (ADR 0002 "Demo accounts") and opens
 * its dashboard. A page rather than a button's action, so the link works in the prerendered
 * landing page before any JavaScript, and the wait and the errors have somewhere to go.
 * Opening it can't replace a session: the route guard forwards signed-in visitors, and
 * `startDemo` checks again in case the guard didn't wait for the answer.
 */
function DemoPage() {
  const navigate = useNavigate();
  const { mutate, error } = useStartDemo();
  const waking = useServerWaking();
  const [attempt, setAttempt] = useState(0);

  const start = useCallback(
    (signal: AbortSignal) =>
      // Not called if the visitor has left the page meanwhile.
      mutate(signal, { onSuccess: () => void navigate('/dashboard', { replace: true }) }),
    [mutate, navigate],
  );

  useEffect(() => {
    const controller = new AbortController();
    // A tick later, so StrictMode's extra mount is cancelled before it creates an account.
    const timer = setTimeout(() => start(controller.signal), 0);
    return () => {
      clearTimeout(timer);
      // Left the page: a late answer must not replace whatever session comes next.
      controller.abort();
    };
  }, [start, attempt]);

  if (error) return <DemoFailed error={error} onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <>
      <AuthPageHeader
        title="Setting up your demo"
        description="Your own copy of JobTrack, filled with three months of example applications, interviews and notes."
      />
      <ServerWakingNotice className="mt-8" />
      <div role="status" className="mt-8">
        {/* Decorative: the server reports no progress, so this only shows time passing. It
            starts over once the server is awake, when the account is really being filled. */}
        {!waking && (
          <div
            aria-hidden="true"
            className="mb-4 h-1.5 overflow-hidden bg-muted motion-reduce:hidden"
          >
            <div className="h-full origin-left animate-long-wait bg-brand" />
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          Filling your demo takes up to 20 seconds on our free server. Your dashboard opens by
          itself.
        </p>
      </div>
    </>
  );
}

function DemoFailed({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const limited = isApiError(error) && error.status === 429;
  return (
    <>
      <AuthPageHeader
        title="The demo didn’t start"
        description="You can also create a free account: it only takes a moment."
      />
      <Alert className="mt-6">
        {limited
          ? `Several demos were started from this network already. Try again in ${formatWait(error.retryAfterSeconds ?? 60)}.`
          : isApiError(error)
            ? error.detail
            : 'Something went wrong. Try again in a moment.'}
      </Alert>
      <div className="mt-8 flex flex-wrap gap-3">
        {!limited && <Button onClick={onRetry}>Try again</Button>}
        <Button asChild variant={limited ? 'default' : 'outline'}>
          <Link to="/register">Create a free account</Link>
        </Button>
      </div>
    </>
  );
}

export { DemoPage };
