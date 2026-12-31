import { ConvexProvider, ConvexReactClient } from 'convex/react';
import { createRoot } from 'react-dom/client';
import { createAccount } from './account.js';
import App from './App.jsx';
import { askConsent } from './consent.js';
import { createGame, functionsUrl } from './game.js';
import { readKey } from './own-key.js';
import { createReview } from './review.js';
import './style.css';

// The agent files and the runtime are published next to the page and are not
// bundled, so what runs here is exactly what anyone can read.
// They share a folder with the manifest's action module; its name changes with every
// build, so a browser never mixes a kept old script with a new one.
const folder = new URL('./', document.baseURI).href;
let scripts;
const findScripts = async () => {
  const response = await fetch(new URL('agent-manifest.json', folder));
  if (!response.ok) throw new TypeError('no manifest');
  return new URL((await response.json()).actions.module, folder);
};
const published = async (path) => {
  scripts ??= findScripts().catch((error) => {
    scripts = undefined; // so the next use tries again
    throw error;
  });
  return import(/* @vite-ignore */ new URL(path, await scripts).href);
};
void published('buyers.js').catch(() => {}); // a head start; errors show on first use

const siteUrl = import.meta.env.VITE_CONVEX_SITE_URL.replace(/\/+$/, '');
// VITE_CONVEX_URL is only needed when Convex uses custom domains.
const apiUrl = import.meta.env.VITE_CONVEX_URL || functionsUrl(siteUrl);

// __FAKE_AI__ is false in every build, which removes the fake from it.
const fake = __FAKE_AI__ ? await import('./fake-server.js') : null;

const game = createGame({
  siteUrl,
  apiUrl,
  ownKey: readKey(),
  // In fake mode a key is not used, so that a scripted game never reaches Groq.
  loadBuyer: async (options) => (await published('buyers.js')).createBuyer({ ...options, siteUrl: folder, ...(fake && { byok: undefined }) }),
  loadHustler: async (options) => (fake ? fake.createFakeHustler(options) : (await published('hustler.js')).createHustler({ ...options, siteUrl: folder })),
  consent: askConsent,
  review: createReview(async () => (await published('runtime/action-transport.js')).reviewActions),
});

// The optional sign-in comes back to the root of the hosted page, so a copy of the page
// elsewhere does not offer it. Its policy would not allow WorkOS either.
const hosted = import.meta.env.DEV || location.origin === new URL(siteUrl).origin;
const account = hosted && !fake ? createAccount({ apiUrl, game }) : null;
void account?.comeBack();

// A glob, unlike an import, may find no file.
const { default: recording } = import.meta.glob('./recording.json', { eager: true })['./recording.json'] ?? {};

const convex = fake ? fake.createFakeClient(apiUrl) : new ConvexReactClient(apiUrl);
const banner = __FAKE_AI__ ? <p className="fake">FAKE AI: scripted replies for testing. No real model.</p> : null;

createRoot(document.getElementById('root')).render(
  <ConvexProvider client={convex}>
    {banner}
    <App game={game} recording={recording} account={account} />
  </ConvexProvider>,
);
