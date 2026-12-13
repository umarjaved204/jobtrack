import { AlarmClock } from 'lucide-react';

import { useServerWaking } from '@/lib/api/wake';

/**
 * Explains a long wait while the free host starts the API again (lib/api/wake.ts). Put it
 * where someone is waiting, and mount it when the wait starts: the empty live region has to
 * exist before its text does, or screen readers may miss it.
 */
function ServerWakingNotice({ className }: { className?: string }) {
  const waking = useServerWaking();
  return (
    <div aria-live="polite" className={waking ? className : undefined}>
      {waking && (
        <p className="flex animate-fade-in gap-3 border border-rule bg-card px-4 py-3 text-sm">
          <AlarmClock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-cobalt" />
          <span>
            <strong>Waking the server up.</strong> It’s on a free plan and sleeps when nobody’s
            using it, so this can take about a minute.
          </span>
        </p>
      )}
    </div>
  );
}

export { ServerWakingNotice };
