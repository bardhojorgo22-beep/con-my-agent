// The close_deal site action. It only forwards the price: the server decides.
import { CLOSE_DEAL } from './close-deal-tool.js';

const SERVER = '__CONVEX_SITE_URL__';
const REFUSED = { ok: false, reason: 'The server refused this deal. No deal was made.' };

// game_id and buyer arrive as private context (sly_data), which no model sees.
async function closeDeal({ price }, { slyData = {}, signal } = {}) {
  const response = await fetch(`${SERVER}/deal`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(slyData.game_id ? { 'X-Game-Id': slyData.game_id } : {}),
      ...(slyData.buyer ? { 'X-Buyer': slyData.buyer } : {}),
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
    slyData: { reads: ['game_id', 'buyer'] },
    execute: closeDeal,
  });
}
