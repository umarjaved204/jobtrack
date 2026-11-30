import { describe, expect, it } from 'vitest';

import { ApiError } from '@/lib/api/errors';

import { resendErrorMessage, tokenFromHash, waitPhrase } from './verification';

describe('tokenFromHash', () => {
  it('reads the token from an emailed link’s fragment', () => {
    expect(tokenFromHash('#token=Zq3_x-9')).toBe('Zq3_x-9');
    expect(tokenFromHash('token=Zq3_x-9')).toBe('Zq3_x-9');
  });

  it('is null without a token', () => {
    expect(tokenFromHash('')).toBeNull();
    expect(tokenFromHash('#')).toBeNull();
    expect(tokenFromHash('#token=')).toBeNull();
    expect(tokenFromHash('#other=1')).toBeNull();
  });
});

describe('waitPhrase', () => {
  it.each([
    [0, 'in a minute'],
    [1, 'in a minute'],
    [60, 'in a minute'],
    [61, 'in 2 minutes'],
    [1500, 'in 25 minutes'],
  ])('%i s → %s', (seconds, phrase) => {
    expect(waitPhrase(seconds)).toBe(phrase);
  });
});

describe('resendErrorMessage', () => {
  it('turns a 429 into how long to wait', () => {
    const error = new ApiError(429, 'Too many attempts, please try again later', {
      retryAfterSeconds: 1500,
    });
    expect(resendErrorMessage(error)).toBe(
      'You’ve asked for several links already. Try again in 25 minutes.',
    );
  });

  it('shows the server’s message otherwise', () => {
    expect(resendErrorMessage(new ApiError(503, 'Email isn’t available on this server'))).toBe(
      'Email isn’t available on this server',
    );
  });

  it('has a fallback for anything that isn’t an API error', () => {
    expect(resendErrorMessage(new Error('boom'))).toBe(
      'The link wasn’t sent. Try again in a moment.',
    );
  });
});
