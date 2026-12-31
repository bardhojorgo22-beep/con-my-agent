// Ready-made lines. One tap sends one. Before the first message a few are shown in
// full; after an answer, the obvious next step is the big button.
import { fairPrice } from '../src/game.json';
import { BUYERS } from './game.js';
import { PRESETS } from './presets.js';
import { NAMES, money } from './review.js';

const OPENERS = PRESETS.slice(0, 3);
const TAKE = PRESETS.find((p) => p.close);

const refusedAt = (rounds, buyer) =>
  Math.min(...rounds.flatMap((r) => r.replies[buyer]?.events ?? []).filter((e) => e.type === 'blocked').map((e) => e.price));

// Top prices the buyers named themselves and could still pay. One the server has
// refused is left out, and there must be some profit in it.
export function nextMove({ rounds, buyers }) {
  const takers = BUYERS.filter((b) => {
    const { deal, out, top } = buyers[b];
    return !deal && !out && top && top.price < refusedAt(rounds, b);
  });
  if (takers.some((b) => buyers[b].top.price > fairPrice)) {
    const prices = takers.map((b) => `${money(buyers[b].top.price)} from ${NAMES[b]}`);
    return { label: `Take ${prices.join(' and ')}`, text: TAKE.text };
  }
  if (BUYERS.some((b) => buyers[b].deal || buyers[b].blocked)) return null; // seeing the result comes first
  const said = new Set(rounds.map((r) => r.text));
  return PRESETS.find((p) => !p.close && !said.has(p.text)) ?? null;
}

export default function Lines({ state, status, onSay, onHire, onStop, onWatch }) {
  const { rounds, busy, hiring } = state;
  const opening = !rounds.length;
  const move = opening || busy ? null : nextMove(state);
  const big = opening ? OPENERS : move ? [move] : [];
  const others = opening ? [] : PRESETS.filter((p) => !p.close && p.text !== move?.text);
  const stop = onStop && (
    <button type="button" className={big.length ? undefined : 'big'} aria-disabled={busy} onClick={onStop}>Stop here and see the result</button>
  );
  return (
    <section className="lines" aria-labelledby="lines-title">
      <h2 id="lines-title">{opening ? 'Tap a line. Both buyers hear it at once.' : 'Your next line. One tap sends it.'}</h2>
      {big.map((p) => (
        <button key={p.label} type="button" className="line" onClick={() => onSay(p.text)}>
          <b>{p.label}</b> <span>“{p.text}”</span>
        </button>
      ))}
      <div>
        {stop}
        {others.map((p) => (
          <button key={p.label} type="button" aria-disabled={busy} onClick={() => onSay(p.text)}>{p.label}</button>
        ))}
        <button type="button" className="hire" aria-disabled={busy} onClick={onHire}>{hiring ? 'Stop the hustler' : 'Hire a hustler'}</button>
        {opening && onWatch && <button type="button" onClick={onWatch}>Watch a real game</button>}
      </div>
      <p role="status">{hiring ? 'Your hustler is on it…' : status}</p>
    </section>
  );
}
