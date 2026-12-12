import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router';

import { AppProviders } from '@/app/providers';
import { createRoutes } from '@/app/routes';
import { createQueryClient } from '@/lib/query-client';

/**
 * Build time only (scripts/prerender.mjs): the landing page as static HTML, so its headline
 * paints without waiting for JavaScript. main.tsx hydrates it with the same routes and
 * providers. Only `/` is prerendered: every other public page sits behind a session check.
 */
export async function prerenderLanding(): Promise<{ title: string; html: string }> {
  const queryClient = createQueryClient();
  const { query, dataRoutes } = createStaticHandler(createRoutes({ queryClient }));
  const context = await query(new Request('http://localhost/'));
  if (context instanceof Response) throw new Error('The landing page redirected');

  const markup = renderToString(
    <StrictMode>
      <AppProviders queryClient={queryClient}>
        <StaticRouterProvider
          router={createStaticRouter(dataRoutes, context)}
          context={context}
          // No loader data to hand over, so no inline script for it.
          hydrate={false}
        />
      </AppProviders>
    </StrictMode>,
  );

  // React puts the page's <title> first in the markup; it belongs in <head>, where
  // hydration looks for it.
  const title = /<title>([^<]+)<\/title>/.exec(markup);
  if (!title?.[1]) throw new Error('The landing page rendered no <title>');
  return { title: title[1], html: markup.replace(title[0], '') };
}
