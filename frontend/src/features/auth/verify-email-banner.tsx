import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MailCheck } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import type { User } from '@/types/auth';

import { accountQueryKey, fetchAccount, markEmailVerified } from './api';
import { useCurrentUser, useEmailDelivery, useResendVerification } from './hooks';
import { resendErrorMessage } from './verification';

/**
 * "Confirm your email address" strip at the top of the app (ADR 0002: verification is
 * non-blocking). Shown only to unconfirmed users on a server that sends email; "Not now"
 * hides it until the next page load.
 */
function VerifyEmailBanner() {
  const user = useCurrentUser();
  const [dismissed, setDismissed] = useState(false);

  // Confirmed users (most of them) never ask the server about email; demo accounts have none.
  if (!user || user.is_demo || user.email_verified_at || dismissed) return null;
  return <BannerIfEmailWorks user={user} onDismiss={() => setDismissed(true)} />;
}

function BannerIfEmailWorks(props: { user: User; onDismiss: () => void }) {
  // Unknown (loading, failed) counts as "no": never offer a link the server can't send.
  return useEmailDelivery() === true ? <Banner {...props} /> : null;
}

function Banner({ user, onDismiss }: { user: User; onDismiss: () => void }) {
  const queryClient = useQueryClient();
  const resend = useResendVerification();

  // The link usually opens in another tab: check again whenever this one regains focus.
  const account = useQuery({
    queryKey: accountQueryKey,
    queryFn: fetchAccount,
    initialData: user,
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
  });
  const confirmedAt = account.data.email_verified_at;
  useEffect(() => {
    if (confirmedAt) markEmailVerified(queryClient, confirmedAt);
  }, [confirmedAt, queryClient]);

  const outcome = resend.isSuccess
    ? `We’ve sent a new link to ${user.email}. Earlier links no longer work.`
    : resend.isError
      ? resendErrorMessage(resend.error)
      : '';

  return (
    <section aria-labelledby="verify-email-title" className="border-b border-rule bg-card">
      <div className="mx-auto flex max-w-page flex-wrap items-center gap-x-6 gap-y-3 page-gutter py-3 text-sm">
        <MailCheck aria-hidden="true" className="size-5 shrink-0 text-cobalt" />
        <div className="min-w-0 flex-1 basis-64">
          <h2 id="verify-email-title" className="font-semibold">
            Confirm your email address
          </h2>
          <p className="text-muted-foreground">
            Open the link we sent to{' '}
            <span className="font-semibold break-all text-foreground">{user.email}</span>.
            Everything works in the meantime.
          </p>
          {/* Always rendered, so screen readers announce the outcome when it appears. */}
          <p role="status" className="mt-1 font-semibold empty:hidden">
            {outcome}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={resend.isPending}
            onClick={() => resend.mutate()}
          >
            {resend.isPending ? 'Sending…' : 'Send a new link'}
          </Button>
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            Not now
          </Button>
        </div>
      </div>
    </section>
  );
}

export { VerifyEmailBanner };
