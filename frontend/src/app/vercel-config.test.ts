import { describe, expect, it } from 'vitest';

import packageJson from '../../package.json?raw';
import vercelJson from '../../vercel.json?raw';

type Config = {
  installCommand: string;
  routes: {
    src: string;
    dest: string;
    transforms: {
      type: string;
      op: string;
      target: { key: string };
      args: string;
      env: string[];
    }[];
  }[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
};
const config = JSON.parse(vercelJson) as Config;

/* How Vercel forwards /api to the backend (docs/deployment.md "How a request gets there"). */
describe('the /api proxy on Vercel', () => {
  const [api] = config.routes;

  it('forwards /api with its path, and nothing else', () => {
    expect(config.routes).toHaveLength(1);
    const match = new RegExp(api?.src ?? '');
    expect('/api/v1/auth/login'.replace(match, api?.dest ?? '')).toMatch(
      /^https:\/\/[^/]+\/api\/v1\/auth\/login$/,
    );
    expect(match.test('/applications')).toBe(false);
    expect(match.test('/models/api/config.json')).toBe(false);
  });

  it('adds the origin secret from the environment, never a value committed here', () => {
    expect(api?.transforms).toEqual([
      {
        type: 'request.headers',
        op: 'set',
        target: { key: 'x-origin-secret' },
        args: '$ORIGIN_SECRET',
        env: ['ORIGIN_SECRET'],
      },
    ]);
  });

  it('never caches an API response: they are private to one user', () => {
    const rule = config.headers.find(({ source }) => source === '/api/(.*)');
    expect(rule?.headers).toContainEqual({ key: 'x-vercel-enable-rewrite-caching', value: '0' });
  });
});

it('installs with the pnpm version package.json names: Vercel would guess an old one', () => {
  const { packageManager } = JSON.parse(packageJson) as { packageManager: string };
  expect(packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  expect(config.installCommand).toContain("require('./package.json').packageManager");
  expect(config.installCommand).toContain('--frozen-lockfile');
});

it('pins the Node major: Vercel would otherwise build with its newest', () => {
  const { engines } = JSON.parse(packageJson) as { engines: { node: string } };
  expect(engines.node).toBe('24.x');
});
