import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { buildDist, versionScripts } from './scripts/build-agents.mjs';
import { contentSecurityPolicy } from './scripts/deploy-csp.mjs';
import { functionsUrl } from './web/game.js';

const root = fileURLToPath(new URL('./', import.meta.url));
const FAKE_PORT = 5173;

export default defineConfig(async ({ command, mode, isPreview }) => {
  if (process.env.VITEST || isPreview) return { root, publicDir: false };

  const fake = mode === 'fake';
  if (fake && command === 'build') throw new Error('The fake AI is for development only and cannot be built.');
  const siteUrl = fake ? `http://localhost:${FAKE_PORT}` : loadEnv(mode, root, 'VITE_').VITE_CONVEX_SITE_URL;
  if (!siteUrl) throw new Error('Set VITE_CONVEX_SITE_URL to the Convex site URL (https://<name>.convex.site).');
  const cloudUrl = (!fake && loadEnv(mode, root, 'VITE_').VITE_CONVEX_URL) || functionsUrl(siteUrl);

  // public/ holds placeholders, so Vite must not copy it: buildDist fills them.
  const agentFiles = (outDir) => buildDist({ outDir, siteUrl, model: process.env.LLM_MODEL || undefined });
  const devDir = join(root, 'node_modules', '.duel-dev');
  if (command === 'serve') agentFiles(devDir);

  let outDir;
  return {
    root,
    base: './', // works in any folder of a static host
    publicDir: command === 'serve' ? devDir : false,
    server: { port: FAKE_PORT, strictPort: true },
    define: {
      __FAKE_AI__: JSON.stringify(fake),
      'import.meta.env.VITE_CONVEX_SITE_URL': JSON.stringify(siteUrl),
    },
    plugins: [
      {
        name: 'agent-files',
        apply: 'build',
        configResolved: (config) => {
          outDir = resolve(config.root, config.build.outDir);
        },
        writeBundle: () => {
          agentFiles(outDir);
          versionScripts(outDir);
        },
        // The hosted page also gets this as a header. The tag covers other hosts.
        transformIndexHtml: () => [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: contentSecurityPolicy({ siteUrl, cloudUrl }) },
            injectTo: 'head-prepend',
          },
        ],
      },
      fake && {
        name: 'fake-ai',
        apply: 'serve',
        async configureServer(server) {
          const { createFakeServer } = await import('./web/fake-server.js');
          server.middlewares.use(createFakeServer());
        },
      },
    ],
  };
});
