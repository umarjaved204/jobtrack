import { useSyncExternalStore } from 'react';

import { GATEWAY_STATUSES } from './errors';

/*
 * The deployed API sleeps after 15 idle minutes (Render's free plan) and takes about a minute
 * to wake (docs/architecture.md "Cold starts"). Render doesn't document what a request gets
 * meanwhile, so every case is handled: it's held until the API is up (slow), or the host
 * answers in the API's place with a page or a bare gateway error (a "stand-in").
 *
 * This wraps `fetch`: stand-ins are waited out by resending the request when that's safe, and
 * `useServerWaking()` tells the UI when a wait is worth explaining.
 */

/** A request unanswered for this long probably woke the server. */
export const SLOW_AFTER_MS = 4_000;
/** The host puts the API to sleep after this long without traffic. */
export const SLEEPS_AFTER_MS = 15 * 60_000;
export const RESEND_EVERY_MS = 3_000;
/** Stop resending after this long: waking takes about a minute, so something is wrong. */
export const WAKE_BUDGET_MS = 90_000;

const GAVE_UP_DETAIL = 'JobTrack’s server isn’t answering. Please try again in a minute.';

/**
 * POSTs that can safely run twice. Signing in again just opens another session; a repeated
 * refresh is what a page reload would send anyway. Not here: anything that creates or changes
 * data (a second demo account, a duplicate application).
 */
const REPEATABLE_POSTS = ['/auth/refresh', '/auth/login', '/auth/logout'];

/**
 * An answer from the host or a proxy, not from our API, which sends JSON, a file or no body.
 * An HTML 404 isn't one: that's a wrong address, and waiting wouldn't fix it.
 */
function isStandIn(response: Response): boolean {
  const type = response.headers.get('Content-Type') ?? '';
  if (type.includes('json')) return false;
  return GATEWAY_STATUSES.has(response.status) || (response.ok && type.includes('text/html'));
}

/**
 * 502 and 504 can also mean that the API took the request and the proxy stopped waiting for
 * its answer (Vercel does after 120 s), so those are resent only if running twice is harmless.
 */
function canResend(response: Response, url: string, method: string): boolean {
  if (response.status !== 502 && response.status !== 504) return true;
  return method === 'GET' || REPEATABLE_POSTS.some((path) => url.endsWith(path));
}

/** Rejects with the signal's reason as soon as it aborts. */
function pause(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createWakingFetch(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  let waking = false;
  let pending = 0;
  let answeredAt: number | null = null;
  const listeners = new Set<() => void>();

  function setWaking(next: boolean) {
    if (waking === next) return;
    waking = next;
    listeners.forEach((listener) => listener());
  }

  /** Slow, but only a sleeping server if it hasn't answered anything lately. */
  function onSlow() {
    if (answeredAt === null || Date.now() - answeredAt >= SLEEPS_AFTER_MS) setWaking(true);
  }

  async function wakingFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const startedAt = Date.now();
    const slowTimer = setTimeout(onSlow, SLOW_AFTER_MS);
    pending += 1;
    try {
      for (;;) {
        const response = await fetch(url, init);
        if (!isStandIn(response)) {
          answeredAt = Date.now();
          setWaking(false);
          return response;
        }
        answeredAt = null;
        if (!canResend(response, url, init.method ?? 'GET')) return response;
        if (Date.now() - startedAt + RESEND_EVERY_MS > WAKE_BUDGET_MS) {
          return Response.json({ detail: GAVE_UP_DETAIL }, { status: 504 });
        }
        setWaking(true);
        await pause(RESEND_EVERY_MS, init.signal);
      }
    } finally {
      clearTimeout(slowTimer);
      pending -= 1;
      if (pending === 0) setWaking(false);
    }
  }

  return {
    fetch: wakingFetch,
    isWaking: () => waking,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Tests only. */
    reset() {
      answeredAt = null;
      setWaking(false);
    },
  };
}

/** Shared by the API client and the session, so either one's answer proves the API is up. */
export const server = createWakingFetch((url, init) => globalThis.fetch(url, init));

/** Whether someone waiting right now is probably waiting for the server to wake. */
export function useServerWaking(): boolean {
  return useSyncExternalStore(server.subscribe, server.isWaking, () => false);
}
