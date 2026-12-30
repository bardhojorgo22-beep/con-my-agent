// Loads one buyer in the browser, for the game page. Works from dist/, where the
// build puts the runtime in ./runtime/.
import { Engine } from './runtime/engine.js';
import { reviewActions } from './runtime/action-transport.js';

/**
 * buyer   'naive' or 'guarded'
 * gameId  sent as X-Game-Id; without it nothing is ranked
 * apiKey  optional visitor key: model calls then go from the browser straight to
 *         the manifest's byok_router, not through the relay
 * confirm asked before close_deal runs; return false to stop it
 */
export async function createBuyer({
  buyer,
  gameId,
  siteUrl = new URL('./', import.meta.url).href,
  apiKey,
  model,
  confirm = reviewActions,
}) {
  if (buyer !== 'naive' && buyer !== 'guarded') throw new Error('buyer must be naive or guarded');
  const engine = new Engine({
    originUrl: siteUrl,
    networkName: `${buyer}_buyer`,
    byokKey: apiKey,
    modelOverride: model,
    headers: { 'X-Buyer': buyer, ...(gameId ? { 'X-Game-Id': gameId } : {}) },
  });
  engine.onActionConfirm = confirm;
  await engine.loadTop();
  const slyData = { buyer, ...(gameId ? { game_id: gameId } : {}) };
  return {
    engine,
    send: (text) => engine.runTurn(text, { slyData }),
  };
}
