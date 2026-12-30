import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { createGame } from './game.js';
import { createReview } from './review.js';
import './style.css';

// The agent files and the runtime are published next to the page and are not
// bundled, so what runs here is exactly what anyone can read.
const published = (path) => import(/* @vite-ignore */ new URL(path, document.baseURI).href);
void published('buyers.js').catch(() => {}); // a head start; errors show on first use

const game = createGame({
  siteUrl: import.meta.env.VITE_CONVEX_SITE_URL.replace(/\/+$/, ''),
  // Only needed when Convex uses custom domains.
  apiUrl: import.meta.env.VITE_CONVEX_URL || undefined,
  loadBuyer: async (options) => (await published('buyers.js')).createBuyer(options),
  review: createReview(async () => (await published('runtime/action-transport.js')).reviewActions),
});

// __FAKE_AI__ is false in every build, which removes the banner from it.
const banner = __FAKE_AI__ ? <p className="fake">FAKE AI: scripted replies for testing. No real model.</p> : null;

createRoot(document.getElementById('root')).render(
  <>
    {banner}
    <App game={game} />
  </>,
);
