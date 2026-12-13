// Runs after `vite build` (see "build" in package.json). Turns dist/index.html into:
//
//   app.html     the empty shell, as built: what every client route is served
//   index.html   the same page with the landing page's HTML inside: only for `/`
//
// Two files, because serving the landing page's HTML on /dashboard would flash the wrong
// page. The fallback to app.html is set in vercel.json, the Dockerfile (nginx) and
// vite.config.ts (`vite preview`); src/app/prerender.test.tsx keeps them in step.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

process.env.NODE_ENV = 'production';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = new URL('../dist/', import.meta.url);

/** Replaces `target`, which must occur exactly once: a silent no-op would ship a blank page. */
function replaceOnce(html, target, replacement) {
  if (html.split(target).length !== 2) {
    throw new Error(`prerender: expected exactly one ${target} in dist/index.html`);
  }
  return html.replace(target, () => replacement);
}

// Vite only as a TypeScript module loader: no config file (no plugins or dependency
// pre-bundling needed), no port opened.
const vite = await createServer({
  configFile: false,
  root,
  mode: 'production',
  appType: 'custom',
  logLevel: 'error',
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});

try {
  const { prerenderLanding } = await vite.ssrLoadModule('/src/app/prerender.tsx');
  const { title, html } = await prerenderLanding();
  const shell = await readFile(new URL('index.html', dist), 'utf8');

  let page = replaceOnce(shell, '<title>JobTrack</title>', `<title>${title}</title>`);
  page = replaceOnce(page, '<div id="root"></div>', `<div id="root">${html}</div>`);

  await writeFile(new URL('app.html', dist), shell);
  await writeFile(new URL('index.html', dist), page);
  console.log(`prerendered / (${(html.length / 1024).toFixed(1)} KB of HTML)`);
} finally {
  await vite.close();
}
