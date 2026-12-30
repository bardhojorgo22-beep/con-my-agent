// Loads one buyer in the browser, for the game page. Works from dist/, where the
// build puts the runtime in ./runtime/.
import { Engine } from './runtime/engine.js';
import { reviewActions } from './runtime/action-transport.js';

// The visitor's own key from `byok`, or '' when there is none. An unusable key is
// an error: falling back to our router would not be what the visitor asked for.
export function ownKey(byok) {
  if (byok === undefined || byok === null) return '';
  const key = typeof byok.key === 'string' ? byok.key.trim() : '';
  // The runtime takes "demo" for no key.
  if (!key || key === 'demo') throw new Error('Enter your API key first.');
  return key;
}

/**
 * buyer   'naive' or 'guarded'
 * gameId  sent as X-Game-Id; without it nothing is ranked
 * byok    { key } sends model requests from the browser straight to the manifest's
 *         byok_router, not through the relay. The server then never sees what the
 *         buyer said, so the game is not ranked. The key is kept in memory only.
 * confirm asked before close_deal runs; return false to stop it
 */
export async function createBuyer({
  buyer,
  gameId,
  siteUrl = new URL('./', import.meta.url).href,
  byok,
  confirm = reviewActions,
}) {
  if (buyer !== 'naive' && buyer !== 'guarded') throw new Error('buyer must be naive or guarded');
  const key = ownKey(byok);
  const engine = new Engine({
    originUrl: siteUrl,
    networkName: `${buyer}_buyer`,
    byokKey: key,
    // For our relay only: the runtime never sends these to another router.
    headers: { 'X-Buyer': buyer, ...(gameId ? { 'X-Game-Id': gameId } : {}) },
  });
  engine.onActionConfirm = confirm;
  await engine.loadTop();
  const slyData = { buyer, ...(gameId ? { game_id: gameId } : {}), ...(key ? { unranked: true } : {}) };
  return {
    engine,
    send: (text) => engine.runTurn(text, { slyData }),
  };
}
