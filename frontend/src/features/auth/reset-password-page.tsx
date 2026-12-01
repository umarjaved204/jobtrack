import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { PasswordInput } from '@/components/ui/password-input';
import { isApiError } from '@/lib/api/errors';
import { session } from '@/lib/api/session';

import { confirmPasswordReset } from './api';
import { AuthPageHeader } from './auth-page-parts';
import { applyServerError } from './form-errors';
import { PASSWORD_MIN, type ResetPasswordValues, resetPasswordSchema } from './schemas';
import { useFormAlert } from './use-form-alert';
import { BROKEN_LINK_DETAIL, tokenFromHash } from './verification';

/**
 * Where the emailed reset link lands (`/reset-password#token=…`). Unlike the verification
 * page, nothing is sent on load: the token goes to the server only with the new password,
 * so a link scanner that runs JavaScript still can't use it up (ADR 0002). The token is
 * removed from the address bar as soon as it's read.
 */
function ResetPasswordPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => tokenFromHash(location.hash));
  const [brokenDetail, setBrokenDetail] = useState<string | null>(
    token ? null : BROKEN_LINK_DETAIL,
  );

  useEffect(() => {
    if (location.hash) {
      void navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, preventScrollReset: true },
      );
    }
  }, [location.hash, location.pathname, location.search, navigate]);

  function onReset() {
    // Every session was revoked on the server. If this tab had one, ending it clears its
    // data, tells other tabs, and the sign-out handler opens the login page.
    const hadSession = session.getAccessToken() !== null;
    session.end('password-reset');
    if (!hadSession) void navigate('/login?reason=password-reset', { replace: true });
  }

  return (
    <>
      <meta name="referrer" content="no-referrer" />
      {brokenDetail || !token ? (
        <>
          <AuthPageHeader
            title="This link doesn’t work"
            description={brokenDetail ?? BROKEN_LINK_DETAIL}
          />
          <Button asChild className="mt-8">
            <Link to="/forgot-password">Ask for a new link</Link>
          </Button>
        </>
      ) : (
        <>
          <AuthPageHeader
            title="Choose a new password"
            description="Saving it signs you out on every device. Then sign in with the new password."
          />
          <div className="mt-8">
            <ResetPasswordForm token={token} onReset={onReset} onBrokenLink={setBrokenDetail} />
          </div>
        </>
      )}
    </>
  );
}

function ResetPasswordForm({
  token,
  onReset,
  onBrokenLink,
}: {
  token: string;
  onReset: () => void;
  onBrokenLink: (detail: string) => void;
}) {
  const alert = useFormAlert();
  const form = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async ({ password }) => {
    alert.clear();
    try {
      await confirmPasswordReset(token, password);
      onReset();
    } catch (error) {
      if (isApiError(error) && error.status === 400) {
        onBrokenLink(error.detail);
        return;
      }
      // Anything else leaves the token unspent: the same link can be submitted again.
      alert.showOutcome(applyServerError(error, form.setError, ['password']));
    }
  });

  return (
    <form noValidate onSubmit={onSubmit} className="grid gap-5">
      {alert.message && <Alert>{alert.message}</Alert>}
      <FormField
        label="New password"
        description={`At least ${PASSWORD_MIN} characters.`}
        error={errors.password?.message}
      >
        <PasswordInput autoComplete="new-password" {...form.register('password')} />
      </FormField>
      <Button type="submit" size="lg" disabled={isSubmitting || alert.isWaiting} className="mt-1">
        {isSubmitting
          ? 'Saving…'
          : alert.isWaiting
            ? `Try again in ${alert.waitSeconds}s`
            : 'Save new password'}
      </Button>
    </form>
  );
}

export { ResetPasswordPage };
