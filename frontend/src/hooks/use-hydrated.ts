import { useSyncExternalStore } from 'react';

const subscribe = () => () => undefined;

/**
 * False in the prerendered HTML and while React hydrates it, true from then on. For what
 * the build can't know (today's date) or must not ship (a form that can't work before its
 * JavaScript). Pages that aren't prerendered get true on their first render: no flash.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
