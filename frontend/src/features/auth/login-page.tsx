import { Link, useSearchParams } from 'react-router';

import { Alert } from '@/components/ui/alert';
import { safeNextPath } from '@/lib/safe-next-path';

import { authLink } from './auth-link';
import { AuthPageHeader } from './auth-page-parts';
import { useDemoOffered } from './hooks';
import { LoginForm } from './login-form';

function LoginPage() {
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const reason = params.get('reason');
  const demoOffered = useDemoOffered();

  return (
    <>
      <AuthPageHeader title="Sign in" description="Pick up your search where you left it." />
      {reason === 'expired' && (
        <Alert tone="info" className="mt-6">
          Your session expired. Sign in again to carry on.
        </Alert>
      )}
      {reason === 'password-reset' && (
        <Alert tone="info" className="mt-6">
          Your password has been changed and you’ve been signed out everywhere. Sign in with the new
          one.
        </Alert>
      )}
      {reason === 'deleted' && (
        <Alert tone="info" className="mt-6">
          Your account and everything in it have been deleted.
        </Alert>
      )}
      {reason === 'demo-ended' && (
        <Alert tone="info" className="mt-6">
          Your demo has ended. You can start a new one, or create a free account to keep your data.
        </Alert>
      )}
      <div className="mt-8">
        <LoginForm next={next} />
      </div>
      <p className="mt-8 text-sm text-muted-foreground">
        New to JobTrack?{' '}
        <Link to={authLink('/register', params.get('next'))} className="link">
          Create an account
        </Link>
        {demoOffered && (
          <>
            {' '}
            or{' '}
            <Link to="/demo" className="link">
              try the demo
            </Link>
          </>
        )}
      </p>
    </>
  );
}

export { LoginPage };
