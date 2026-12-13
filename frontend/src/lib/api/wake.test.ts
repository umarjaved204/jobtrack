import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createWakingFetch,
  RESEND_EVERY_MS,
  SLEEPS_AFTER_MS,
  SLOW_AFTER_MS,
  WAKE_BUDGET_MS,
} from './wake';

const ok = () => Response.json({ status: 'ok' });
const loadingPage = (status = 200) =>
  new Response('<!doctype html><title>Starting</title>', {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
const bare = (status: number) => new Response(null, { status });

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Answers with each response in turn, then keeps giving the last one. */
function setup(...answers: (() => Response)[]) {
  const fetch = vi.fn<FetchFn>(() => {
    const next = (answers.length > 1 ? answers.shift() : answers[0]) ?? ok;
    return Promise.resolve(next());
  });
  return { fetch, server: createWakingFetch(fetch) };
}

/** A fetch that stays unanswered until `answer` is called. */
function held() {
  let answer: (response: Response) => void = () => {};
  const fetch = vi.fn<FetchFn>(() => new Promise((resolve) => (answer = resolve)));
  return { server: createWakingFetch(fetch), answer: (response: Response) => answer(response) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('answers from the host instead of the API', () => {
  it.each([
    ['a loading page', () => loadingPage()],
    ['a loading page with a 503', () => loadingPage(503)],
    ['a bare 502', () => bare(502)],
    ['a bare 504', () => bare(504)],
  ])('resends a GET after %s until the API answers', async (_, standIn) => {
    const { server, fetch } = setup(standIn, standIn, ok);
    const response = server.fetch('/api/v1/tags');

    await vi.advanceTimersByTimeAsync(0);
    expect(server.isWaking()).toBe(true);
    await vi.advanceTimersByTimeAsync(2 * RESEND_EVERY_MS);

    expect((await response).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(server.isWaking()).toBe(false);
  });

  it.each(['/auth/refresh', '/auth/login', '/auth/logout'])(
    'resends POST %s even after a 502: running twice is harmless',
    async (path) => {
      const { server, fetch } = setup(() => bare(502), ok);
      const response = server.fetch(`/api/v1${path}`, { method: 'POST' });
      await vi.advanceTimersByTimeAsync(RESEND_EVERY_MS);
      expect((await response).status).toBe(200);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ['POST', '/auth/demo', 502],
    ['POST', '/applications', 504],
    ['PATCH', '/users/me', 502],
    ['DELETE', '/applications/1', 504],
  ])('never resends %s %s after a %i: the API may have done it', async (method, path, status) => {
    const { server, fetch } = setup(() => bare(status), ok);
    const response = await server.fetch(`/api/v1${path}`, { method });
    expect(response.status).toBe(status);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('resends any request, unchanged, after a loading page: the API never saw it', async () => {
    const { server, fetch } = setup(loadingPage, ok);
    const init = { method: 'POST', body: '{"company":"Monzo"}' };
    const response = server.fetch('/api/v1/applications', init);
    await vi.advanceTimersByTimeAsync(RESEND_EVERY_MS);
    expect((await response).status).toBe(200);
    expect(fetch.mock.calls).toEqual([
      ['/api/v1/applications', init],
      ['/api/v1/applications', init],
    ]);
  });

  it('gives up when the budget is spent, with a message for the user', async () => {
    const { server } = setup(loadingPage);
    const response = server.fetch('/api/v1/tags');
    await vi.advanceTimersByTimeAsync(WAKE_BUDGET_MS);

    expect((await response).status).toBe(504);
    expect(await (await response).json()).toEqual({
      detail: 'JobTrack’s server isn’t answering. Please try again in a minute.',
    });
    expect(server.isWaking()).toBe(false);
  });

  it('stops at once when the request is aborted', async () => {
    const { server, fetch } = setup(loadingPage);
    const controller = new AbortController();
    const response = server.fetch('/api/v1/tags', { signal: controller.signal });
    const outcome = expect(response).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(RESEND_EVERY_MS / 2);
    controller.abort();
    await outcome;
    await vi.advanceTimersByTimeAsync(RESEND_EVERY_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(server.isWaking()).toBe(false);
  });
});

describe('answers from the API are passed on untouched', () => {
  it.each([
    ['its own 503', () => Response.json({ detail: 'The demo is full' }, { status: 503 })],
    ['a 401', () => Response.json({ detail: 'Not authenticated' }, { status: 401 })],
    ['an empty 204', () => bare(204)],
    ['a plain-text 500', () => new Response('Internal Server Error', { status: 500 })],
    ['a file', () => new Response('a,b', { headers: { 'Content-Type': 'text/csv' } })],
    ['an HTML 404 (a wrong address)', () => loadingPage(404)],
  ])('%s', async (_, answer) => {
    const { server, fetch } = setup(answer);
    const response = await server.fetch('/api/v1/tags');
    expect(response.status).toBe(answer().status);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('passes a network failure on: offline is not asleep', async () => {
    const fetch = vi.fn<FetchFn>().mockRejectedValue(new TypeError('Failed to fetch'));
    const server = createWakingFetch(fetch);
    await expect(server.fetch('/api/v1/tags')).rejects.toThrow(TypeError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('isWaking for a held request', () => {
  it('turns on once the request is slow, and off when it is answered', async () => {
    const { server, answer } = held();
    const onChange = vi.fn();
    server.subscribe(onChange);
    const response = server.fetch('/api/v1/tags');

    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS - 1);
    expect(server.isWaking()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.isWaking()).toBe(true);

    answer(ok());
    await response;
    expect(server.isWaking()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('stays off when the server answered lately: it is busy, not asleep', async () => {
    const { server, answer } = held();
    const first = server.fetch('/api/v1/auth/refresh', { method: 'POST' });
    answer(ok());
    await first;

    void server.fetch('/api/v1/auth/demo', { method: 'POST' });
    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS * 3);
    expect(server.isWaking()).toBe(false);
  });

  it('turns on again after enough idle time for the host to put it to sleep', async () => {
    const { server, answer } = held();
    const first = server.fetch('/api/v1/tags');
    answer(ok());
    await first;
    await vi.advanceTimersByTimeAsync(SLEEPS_AFTER_MS);

    void server.fetch('/api/v1/tags');
    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS);
    expect(server.isWaking()).toBe(true);
  });
});
