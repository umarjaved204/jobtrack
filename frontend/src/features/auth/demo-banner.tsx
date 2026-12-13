import { Hourglass } from 'lucide-react';

import { useCurrentUser } from './hooks';

const endTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  hour: 'numeric',
  minute: '2-digit',
});

/** Strip at the top of the app for temporary demo accounts: what happens to changes, and when. */
function DemoBanner() {
  const user = useCurrentUser();
  if (!user?.is_demo) return null;

  return (
    <section aria-label="Demo account" className="border-b border-rule bg-card">
      <p className="mx-auto flex max-w-page items-start gap-3 page-gutter py-3 text-sm">
        <Hourglass aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-cobalt" />
        <span>
          <strong>Demo account.</strong> Your changes are deleted after 24 hours
          {user.expires_at && (
            <>
              {' '}
              (<time dateTime={user.expires_at}>{endTime.format(new Date(user.expires_at))}</time>)
            </>
          )}
          .
        </span>
      </p>
    </section>
  );
}

export { DemoBanner };
