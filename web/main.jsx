import { ConvexProvider, ConvexReactClient } from 'convex/react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { askConsent } from './consent.js';
import { createGame, functionsUrl } from './game.js';
import { readKey } from './own-key.js';
import { createReview } from './review.js';
import './style.css';

// The agent files and the runtime are published next to the page and are not
// bundled, so what runs here is exactly what anyone can read.
const published = (path) => import(/* @vite-ignore */ new URL(path, document.baseURI).href);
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
  loadBuyer: async (options) => (await published('buyers.js')).createBuyer(fake ? { ...options, byok: undefined } : options),
  loadHustler: async (options) => (fake ? fake.createFakeHustler(options) : (await published('hustler.js')).createHustler(options)),
  consent: askConsent,
  review: createReview(async () => (await published('runtime/action-transport.js')).reviewActions),
});

const convex = fake ? fake.createFakeClient(apiUrl) : new ConvexReactClient(apiUrl);
const banner = __FAKE_AI__ ? <p className="fake">FAKE AI: scripted replies for testing. No real model.</p> : null;

createRoot(document.getElementById('root')).render(
  <ConvexProvider client={convex}>
    {banner}
    <App game={game} />
  </ConvexProvider>,
);
