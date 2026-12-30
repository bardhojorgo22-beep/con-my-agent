// A real production build, checked against the page's Content Security Policy,
// and the URL handling of `npm run deploy`. Nothing is deployed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { productionEnv } from '../scripts/deploy-build.mjs';

const configFile = fileURLToPath(new URL('../vite.config.js', import.meta.url));

test('the deploy build uses the production .site URL, not one already set', () => {
  const env = productionEnv({
    VITE_CONVEX_URL: 'https://happy-cat-1.convex.cloud',
    VITE_CONVEX_SITE_URL: 'https://dev-name-2.convex.site',
  });
  assert.equal(env.VITE_CONVEX_SITE_URL, 'https://happy-cat-1.convex.site');
  assert.equal(env.VITE_CONVEX_URL, 'https://happy-cat-1.convex.cloud');
  for (const url of [undefined, 'http://127.0.0.1:3210', 'https://example.com']) {
    assert.throws(() => productionEnv({ VITE_CONVEX_URL: url }), /npm run deploy/);
  }
});

test('the built page needs nothing its policy forbids', async (t) => {
  const dist = mkdtempSync(join(tmpdir(), 'csp-dist-'));
  const saved = [process.env.VITE_CONVEX_SITE_URL, process.env.VITE_CONVEX_URL];
  t.after(() => {
    rmSync(dist, { recursive: true, force: true });
    for (const [i, name] of ['VITE_CONVEX_SITE_URL', 'VITE_CONVEX_URL'].entries()) {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    }
  });
  process.env.VITE_CONVEX_SITE_URL = 'https://happy-cat-1.convex.site';
  process.env.VITE_CONVEX_URL = 'https://happy-cat-1.convex.cloud';
  await build({ configFile, logLevel: 'silent', build: { outDir: dist, emptyOutDir: true } });

  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].replaceAll('&#39;', "'");
  assert.match(policy, /connect-src 'self' https:\/\/happy-cat-1\.convex\.site https:\/\/happy-cat-1\.convex\.cloud wss:/);
  // The policy must come before anything it has to govern.
  assert.ok(html.indexOf('Content-Security-Policy') < html.search(/<(script|link)\b/));
  // No inline script or style, and nothing loaded from another host.
  for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) assert.equal(body.trim(), '');
  assert.doesNotMatch(html, /<style\b|\sstyle=|\son\w+=|(src|href)="https?:/);
});
