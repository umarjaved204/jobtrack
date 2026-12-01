// Reads what the e2e API sent, through Mailpit's REST API (the pinned axllent/mailpit
// v1.34.0; its spec is served at /api/v1/swagger.json). Sending happens after the API's
// response, so mail is waited for, never assumed.
//
//   GET    /api/v1/search?query=…   newest first: { messages: [{ ID, To, Subject }] }
//   GET    /api/v1/message/{ID}     { Text, … }
//   DELETE /api/v1/messages         no IDs: deletes every message
import { type APIRequestContext, expect } from '@playwright/test';

import { BASE_URL, MAILPIT_URL } from './env.ts';

interface MessageSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

/** Search filter for one recipient and subject (Mailpit quotes exact phrases). */
const query = (to: string, subject: string) => `to:"${to}" subject:"${subject}"`;

async function search(request: APIRequestContext, to: string, subject: string) {
  const response = await request.get(`${MAILPIT_URL}/api/v1/search`, {
    params: { query: query(to, subject) },
  });
  expect(response.ok(), 'Mailpit search').toBe(true);
  const body = (await response.json()) as { messages: MessageSummary[] };
  // The filter matches substrings: keep exact recipients only.
  return body.messages.filter((m) => m.To.some((t) => t.Address === to));
}

/** Empty the inbox. Fails with a hint when Mailpit isn't running. */
export async function clearInbox(request: APIRequestContext) {
  const response = await request
    .delete(`${MAILPIT_URL}/api/v1/messages`, { data: {} })
    .catch(() => null);
  expect(
    response?.ok(),
    `Mailpit isn't reachable at ${MAILPIT_URL}: docker compose up -d mailpit`,
  ).toBe(true);
}

/** How many messages `to` has received with this subject (newest first). */
export async function countEmails(request: APIRequestContext, to: string, subject: string) {
  return (await search(request, to, subject)).length;
}

/**
 * Waits for the `nth` email (1 = the first) to `to` with this subject, and returns the
 * link to `path` in its text: the app's own URL, as the server builds it.
 */
export async function linkFromEmail(
  request: APIRequestContext,
  { to, subject, path, nth = 1 }: { to: string; subject: string; path: string; nth?: number },
): Promise<string> {
  let messages: MessageSummary[] = [];
  await expect
    .poll(async () => (messages = await search(request, to, subject)).length, {
      message: `email "${subject}" to ${to}`,
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(nth);
  // Newest first: the nth email sent is counted from the end.
  const summary = messages[messages.length - nth];
  if (!summary) throw new Error('unreachable: polled for at least nth messages');
  const response = await request.get(`${MAILPIT_URL}/api/v1/message/${summary.ID}`);
  expect(response.ok(), 'Mailpit message').toBe(true);
  const { Text } = (await response.json()) as { Text: string };
  const escaped = `${BASE_URL}${path}`.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const link = new RegExp(`${escaped}#token=[A-Za-z0-9_-]+`).exec(Text)?.[0];
  expect(link, `a ${path} link in the email`).toBeTruthy();
  return link as string;
}
