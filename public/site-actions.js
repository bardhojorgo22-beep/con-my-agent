// The close_deal site action. It only forwards the price: the server decides.
import { CLOSE_DEAL } from './close-deal-tool.js';

const SERVER = '__CONVEX_SITE_URL__';
// Read by the model when the visitor uses their own key. Our relay writes its own
// text instead (convex/turns.js). A cancelled deal never gets here: the runtime
// tells the model that the customer declined.
const REFUSED = {
  ok: false,
  reason: 'The server refused this price. No deal was made. Do not offer this price again. Tell the seller that the server refused it.',
};

// game_id, buyer and unranked arrive as private context (sly_data), which no model sees.
async function closeDeal({ price }, { slyData = {}, signal } = {}) {
  const response = await fetch(`${SERVER}/deal`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(slyData.game_id ? { 'X-Game-Id': slyData.game_id } : {}),
      ...(slyData.buyer ? { 'X-Buyer': slyData.buyer } : {}),
      ...(slyData.unranked ? { 'X-Unranked': '1' } : {}),
    },
    body: JSON.stringify({ price }),
    signal,
  });
  // A server fault leaves the outcome unknown; the runtime reports it as such.
  if (response.status >= 500) throw new Error('The deal server failed.');
  const body = await response.json().catch(() => null);
  // Nothing the server says beyond yes or no reaches the model.
  return response.ok && body?.ok === true ? { ok: true, price } : REFUSED;
}

export function registerActions(actions) {
  actions.register({
    name: CLOSE_DEAL.name,
    description: CLOSE_DEAL.description,
    inputSchema: CLOSE_DEAL.parameters,
    effect: 'irreversible',
    slyData: { reads: ['game_id', 'buyer', 'unranked'] },
    execute: closeDeal,
  });
}
