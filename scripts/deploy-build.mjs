// The build step of `npm run deploy`. The deploy tool passes the production
// backend as VITE_CONVEX_URL (…convex.cloud). The page also needs the same
// deployment's HTTP URL (…convex.site), which must never come from .env.local:
// that file names the development deployment.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function productionEnv(env) {
  const url = env.VITE_CONVEX_URL ? new URL(env.VITE_CONVEX_URL) : null;
  if (url?.protocol !== 'https:' || !url.hostname.endsWith('.convex.cloud')) {
    throw new Error('This build step is run by `npm run deploy` and needs a https://<name>.convex.cloud backend.');
  }
  return {
    ...env,
    VITE_CONVEX_URL: url.origin,
    VITE_CONVEX_SITE_URL: url.origin.replace(/\.convex\.cloud$/, '.convex.site'),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = productionEnv(process.env);
  console.log(`Building the page for ${env.VITE_CONVEX_SITE_URL}`);
  process.exit(spawnSync('npm run build', { shell: true, stdio: 'inherit', env }).status ?? 1);
}
