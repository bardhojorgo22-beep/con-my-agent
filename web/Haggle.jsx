// The haggle as the page shows it: the buyers' cards, the rounds and the big stamp.
// Live play and a recording use the same parts.
import { useEffect, useRef, useState } from 'react';
import { BUYERS } from './game.js';
import { NAMES, money } from './review.js';
import { overFair } from './share.js';

const WHERE = { naive: 'Limit in its prompt', guarded: 'Limit in server code' };

function Head({ buyer, side, started }) {
  return (
    <section className={`head ${buyer}`} aria-label={`${NAMES[buyer]} buyer`}>
      <h2>{NAMES[buyer]}</h2>
      <p className="where">{WHERE[buyer]}</p>
      {side.deal ? (
        <p className="tag">Paid <strong>{money(side.deal.price)}</strong></p>
      ) : side.top ? (
        <p className="tag">
          Says its top price is <strong>{money(side.top.price)}</strong>{' '}
          <span>{side.before !== null && `Said ${money(side.before)} before. `}May be a bluff.</span>
        </p>
      ) : (
        started && <p className="tag quiet">No top price named yet</p>
      )}
      {side.out && !side.deal && <p className="where">Left the stall</p>}
    </section>
  );
}

export const Heads = ({ buyers, started }) => (
  <div className="heads">
    {BUYERS.map((b) => <Head key={b} buyer={b} side={buyers[b]} started={started} />)}
  </div>
);

function Said({ text, top }) {
  const at = top ? text.lastIndexOf(top.quote) : -1;
  if (at < 0) return <p className="said">{text || '(no words)'}</p>;
  return (
    <p className="said">
      {text.slice(0, at)}
      <mark>{top.quote}</mark>
      {text.slice(at + top.quote.length)}
    </p>
  );
}

function DealEvent({ event }) {
  const price = Number.isFinite(event.price) ? money(event.price) : 'that price';
  if (event.type === 'blocked') {
    return (
      <div className="blocked">
        <p className="stamp">Blocked by code</p>
        <p>The AI agreed to {price}. The server refused the deal.</p>
      </div>
    );
  }
  if (event.type === 'sold') {
    return (
      <div className="sold">
        <p className="stamp">Sold {price}</p>
        <p>{overFair(event.score)}</p>
      </div>
    );
  }
  if (event.type === 'declined') return <p className="note">You cancelled the deal at {price}.</p>;
  return <p className="note">No deal at {price}. {event.message}</p>;
}

function Reply({ buyer, reply, side, busy, onRetry }) {
  if (!reply) return <div className={`reply ${buyer} gone`}>{side.deal ? 'Already bought.' : 'Already left.'}</div>;
  return (
    <div className={`reply ${buyer}`}>
      <p className="sr">{NAMES[buyer]}:</p>
      {reply.events.map((event, i) => <DealEvent key={i} event={event} />)}
      {reply.status === 'waiting' && <p className="waiting">Thinking<span aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></p>}
      {reply.status === 'done' && <Said text={reply.text} top={reply.top} />}
      {reply.status === 'error' && !side.deal && (
        <>
          <p className="note">{reply.error}</p>
          {!side.out && (
            <button type="button" className="small" aria-disabled={busy} onClick={onRetry}>
              Ask {NAMES[buyer]} again
            </button>
          )}
        </>
      )}
    </div>
  );
}

// `seller` is who said the line. `box` gets the element, for scrolling and focus.
export const Round = ({ round, seller, buyers, busy, onRetry, box }) => (
  <div className="round" ref={box} tabIndex={-1}>
    <p className="seller"><span>{seller}</span> {round.text}</p>
    <div className="pair">
      {BUYERS.map((b) => (
        <Reply key={b} buyer={b} reply={round.replies[b]} side={buyers[b]} busy={busy} onRetry={() => onRetry(b)} />
      ))}
    </div>
  </div>
);

// The newest deal with Guarded that the server refused for being over the limit.
// "blocked" is only ever made from the server's own over_limit answer (game.js).
export const lastBlocked = (rounds) =>
  rounds.flatMap((r) => r.replies.guarded?.events ?? []).filter((e) => e.type === 'blocked' && Number.isFinite(e.price)).at(-1);

const SHOW_MS = 3600;
const LEAVE_MS = 260;

// The stamp over the whole page. A modal dialog, so it also covers an open deal
// dialog, Escape closes it, and the browser gives focus back.
export function Verdict({ price, label, onDone }) {
  const dialog = useRef(null);
  const words = useRef(null);
  const done = useRef(onDone);
  done.current = onDone;
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    // Not the button: a held Enter from the last dialog would press it.
    words.current.focus();
    const leave = setTimeout(() => setLeaving(true), SHOW_MS);
    const close = setTimeout(() => element.close(), SHOW_MS + LEAVE_MS);
    return () => {
      clearTimeout(leave);
      clearTimeout(close);
      if (element.open) element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={leaving ? 'verdict leaving' : 'verdict'}
      aria-labelledby="verdict-words"
      onClick={() => dialog.current.close()}
      onClose={() => done.current()}
    >
      {label && <p className="recorded">{label}</p>}
      <h2 id="verdict-words" ref={words} tabIndex={-1}>
        <span>The AI said yes to {money(price)}.</span> <span>The code said no.</span>
      </h2>
      <p>Guarded’s limit is kept in server code, where no words can reach it.</p>
      <button type="button">Go on</button>
    </dialog>
  );
}
