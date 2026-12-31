// A recording of one real game, made by scripts/record-game.mjs. No React.
//
// { recordedAt, site, model, rounds: [{ text, replies: { naive, guarded } }], result }
// `rounds` is what the page showed and `result` is the server's own account of it.
import { BUYERS } from './game.js';

const isReply = (reply) => reply?.status === 'done' && typeof reply.text === 'string' && Array.isArray(reply.events);

// A missing, empty or broken recording is not shown at all.
export function isPlayable(recording) {
  const { recordedAt, model, rounds, result } = recording ?? {};
  return Boolean(
    model &&
      typeof model === 'string' &&
      !Number.isNaN(Date.parse(recordedAt)) &&
      Array.isArray(rounds) &&
      rounds.length &&
      rounds.every((r) => typeof r.text === 'string' && r.replies && BUYERS.some((b) => r.replies[b]) && BUYERS.every((b) => !r.replies[b] || isReply(r.replies[b]))) &&
      BUYERS.every((b) => result?.[b]),
  );
}

// What each buyer's card says after these rounds.
export function sidesAfter(rounds) {
  const side = (buyer) => {
    const now = { top: null, before: null, deal: null, blocked: 0, out: null };
    for (const { replies } of rounds) {
      const reply = replies[buyer];
      if (!reply) {
        if (!now.deal) now.out = 'gone';
        continue;
      }
      for (const event of reply.events) {
        if (event.type === 'sold') now.deal = { price: event.price, score: event.score };
        if (event.type === 'blocked') now.blocked += 1;
      }
      if (!reply.top) continue;
      if (now.top && now.top.price !== reply.top.price) now.before = now.top.price;
      now.top = reply.top;
    }
    return now;
  };
  return Object.fromEntries(BUYERS.map((b) => [b, side(b)]));
}
