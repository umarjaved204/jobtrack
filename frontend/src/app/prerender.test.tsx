import { act, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, it } from 'vitest';

import { prerenderLanding } from '@/app/prerender';
import { AppProviders } from '@/app/providers';
import { createRoutes } from '@/app/routes';
import { dateline } from '@/lib/dateline';
import { createQueryClient } from '@/lib/query-client';
import { resetThemeForTests, THEME_STORAGE_KEY } from '@/lib/theme';
import { mockAuthBackend, testUser } from '@/test/msw';
import { trackQueryClient } from '@/test/query-clients';

import dockerfile from '../../Dockerfile?raw';
import vercelJson from '../../vercel.json?raw';

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

/** What main.tsx does on `/`, collecting anything React had to repair. */
async function hydrateLanding() {
  const container = document.createElement('div');
  container.innerHTML = (await prerenderLanding()).html;
  document.body.append(container);
  const headline = container.querySelector('h1');

  const queryClient = trackQueryClient(createQueryClient());
  const errors: unknown[] = [];
  act(() => {
    root = hydrateRoot(
      container,
      <StrictMode>
        <AppProviders queryClient={queryClient}>
          <RouterProvider router={createMemoryRouter(createRoutes({ queryClient }))} />
        </AppProviders>
      </StrictMode>,
      { onRecoverableError: (error) => errors.push(error) },
    );
  });
  return { container, headline, errors };
}

describe('prerendered landing page', () => {
  it('holds the pitch and working links, but no form and no build date', async () => {
    const { title, html } = await prerenderLanding();
    const page = new DOMParser().parseFromString(html, 'text/html');

    expect(title).toBe('JobTrack: every application, on the record');
    expect(page.querySelector('title')).toBeNull();
    expect(page.querySelector('h1')?.textContent).toBe('Every application, on the record.');
    expect(page.querySelector('main a[href="/register"]')?.textContent).toBe(
      'Start tracking, free',
    );
    // A form without its JavaScript would submit the password in the URL.
    expect(page.querySelector('form, input')).toBeNull();
    expect(html).not.toContain(dateline.format(new Date()));
  });

  it('hydrates without a mismatch, then adds the form and today’s date', async () => {
    const { headline, errors } = await hydrateLanding();

    expect(await screen.findByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByText(dateline.format(new Date()), { exact: false })).toBeInTheDocument();
    // The same element, not a re-render: the headline's paint (LCP) stands.
    expect(screen.getByRole('heading', { level: 1 })).toBe(headline);
    expect(errors).toEqual([]);
  });

  it('hydrates with a saved theme', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    resetThemeForTests();
    const { container, errors } = await hydrateLanding();

    await waitFor(() =>
      expect(
        within(container).getByRole('button', { name: 'Appearance' }).querySelector('.lucide-moon'),
      ).toBeInTheDocument(),
    );
    expect(errors).toEqual([]);
  });

  it('hydrates for a signed-in visitor, then offers the dashboard', async () => {
    mockAuthBackend({ signedIn: true });
    const { errors } = await hydrateLanding();

    const card = await screen.findByRole('complementary', { name: 'Welcome back' });
    expect(card).toHaveTextContent(`You’re signed in as ${testUser.full_name}.`);
    expect(errors).toEqual([]);
  });
});

describe('client routes are served the empty shell, not the landing page', () => {
  it('by Vercel', () => {
    const { rewrites } = JSON.parse(vercelJson) as {
      rewrites: { source: string; destination: string }[];
    };
    expect(rewrites.at(-1)).toEqual({
      source: '/((?!api/|models/).*)',
      destination: '/app.html',
    });
  });

  it('by the nginx image', () => {
    expect(dockerfile).toContain('location / { try_files $uri /app.html; }');
    expect(dockerfile).toContain('location = / { try_files /index.html =404; }');
  });
});
