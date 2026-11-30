import { isApiError } from '@/lib/api/errors';

/** The server's text for any unusable emailed token (app/services/email_tokens.py). */
export const BROKEN_LINK_DETAIL = 'This link is invalid or has expired. Ask for a new one.';

/** Token from an emailed link's fragment (`#token=…`), or null. */
export function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token ? token : null;
}

/** "in a minute", "in 12 minutes": rounded up, never "in 0 minutes". */
export function waitPhrase(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes === 1 ? 'in a minute' : `in ${minutes} minutes`;
}

/** What to say when "send a new link" fails. */
export function resendErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 429) {
      return `You’ve asked for several links already. Try again ${waitPhrase(error.retryAfterSeconds ?? 60)}.`;
    }
    return error.detail;
  }
  return 'The link wasn’t sent. Try again in a moment.';
}
