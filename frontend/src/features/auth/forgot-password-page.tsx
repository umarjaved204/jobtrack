import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

import { requestPasswordReset } from './api';
import { AuthPageHeader } from './auth-page-parts';
import { applyServerError } from './form-errors';
import { useEmailDelivery } from './hooks';
import { type ForgotPasswordValues, forgotPasswordSchema } from './schemas';
import { useFormAlert } from './use-form-alert';

/** EMAIL_RESET_TOKEN_MINUTES on the server (backend/app/core/config.py). */
const RESET_LINK_MINUTES = 30;

/**
 * "Forgot your password?": asks for an address and gives the same answer whether or not an
 * account uses it (the server does too), so the page can't be used to find accounts.
 */
function ForgotPasswordPage() {
  const emailDelivery = useEmailDelivery();
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (emailDelivery === false) {
    return (
      <>
        <AuthPageHeader
          title="Reset your password"
          description="This server doesn’t send email, so passwords can’t be reset by email here."
        />
        <BackToSignIn />
      </>
    );
  }

  if (sentTo) {
    return (
      <>
        <AuthPageHeader title="Check your inbox" description="Look for an email from JobTrack." />
        <div role="status" className="mt-6 grid gap-3">
          <p>
            If an account uses <span className="font-semibold break-all">{sentTo}</span>, we’ve sent
            it a link to choose a new password. The link works once and expires after{' '}
            {RESET_LINK_MINUTES} minutes.
          </p>
          <p className="text-muted-foreground">
            Nothing after a few minutes? Check your spam folder, or ask again with the address you
            signed up with.
          </p>
        </div>
        <div className="mt-8 flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => setSentTo(null)}>
            Ask again
          </Button>
          <Button asChild variant="ink">
            <Link to="/login">Back to sign in</Link>
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <AuthPageHeader
        title="Reset your password"
        description="Enter the email address you sign in with, and we’ll send you a link to choose a new password."
      />
      <div className="mt-8">
        <ForgotPasswordForm onSent={setSentTo} />
      </div>
      <BackToSignIn />
    </>
  );
}

function ForgotPasswordForm({ onSent }: { onSent: (email: string) => void }) {
  const alert = useFormAlert();
  const form = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async ({ email }) => {
    alert.clear();
    try {
      await requestPasswordReset(email);
      onSent(email);
    } catch (error) {
      alert.showOutcome(applyServerError(error, form.setError, ['email']));
    }
  });

  return (
    <form noValidate onSubmit={onSubmit} className="grid gap-5">
      {alert.message && <Alert>{alert.message}</Alert>}
      <FormField label="Email" error={errors.email?.message}>
        <Input
          type="email"
          autoComplete="email"
          inputMode="email"
          spellCheck={false}
          autoCapitalize="none"
          {...form.register('email')}
        />
      </FormField>
      <Button type="submit" size="lg" disabled={isSubmitting || alert.isWaiting} className="mt-1">
        {isSubmitting
          ? 'Sending…'
          : alert.isWaiting
            ? `Try again in ${alert.waitSeconds}s`
            : 'Send the link'}
      </Button>
    </form>
  );
}

function BackToSignIn() {
  return (
    <p className="mt-8 text-sm text-muted-foreground">
      Remembered it?{' '}
      <Link to="/login" className="link">
        Sign in
      </Link>
    </p>
  );
}

export { ForgotPasswordPage };
